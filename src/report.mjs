// src/report.mjs — 文本/JSON 渲染。纯叶子模块（零内部 import）。
//
// 输出必须逐字节可复现：不打印时间、不打印耗时、不用 Intl 的区域格式。
// 理由是 CI 里要能拿两次输出做 diff，一旦掺进时间戳就永远不等。

const pct = (x, d = 2) => `${(x * 100).toFixed(d)}%`;

/** 千分位分隔，手写以保证与区域设置无关 */
export function num(n) {
  const s = String(Math.trunc(Math.abs(n)));
  const neg = n < 0 ? '-' : '';
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return neg + out;
}

function pad(s, w) {
  const str = String(s);
  // 中文字符按 2 列宽估算，避免表格在等宽字体下错位
  let width = 0;
  for (const ch of str) width += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
  return str + ' '.repeat(Math.max(0, w - width));
}

function section(title) {
  return `\n${title}\n${'-'.repeat(60)}`;
}

export function renderAnalyze(r) {
  const { scheme, next, sample, consistency, migration, balance, cross, verdict, exitCode, findings } = r;
  const lines = [];
  lines.push('shardproof analyze');
  lines.push('');
  lines.push(`方案        ${scheme.type}（${scheme.info.label}）`);
  lines.push(`节点        ${scheme.nodes.join(', ')} → +${r.newNode}`);
  lines.push(
    `键样本      ${num(migration.total)} 个（${sample.distribution}，seed=${sample.seed}` +
      `${sample.distribution === 'zipf' ? `，distinct=${sample.distinct}` : ''}）`,
  );
  if (scheme.type === 'ring') lines.push(`虚拟节点    ${scheme.params.vnodes}`);
  if (scheme.type === 'maglev') lines.push(`查找表      ${num(scheme.params.tableSize)} 槽`);

  lines.push(section('结论'));
  lines.push(`判定        ${verdict}`);
  lines.push(`退出码      ${exitCode}`);

  lines.push(section('一致性'));
  if (consistency.violated === 0) {
    lines.push(`严格一致性  通过 —— 没有任何键从旧节点迁到另一个旧节点`);
  } else {
    lines.push(
      `严格一致性  违反 —— ${num(consistency.violated)} / ${num(consistency.total)} 个键` +
        `（${pct(consistency.violatedRatio)}）从旧节点迁到了另一个旧节点`,
    );
  }
  lines.push(`迁入新节点  ${num(consistency.movedToNew)} 个（${pct(consistency.movedToNew / consistency.total)}）`);
  if (consistency.examples.length > 0) {
    lines.push('反例');
    for (const ex of consistency.examples) {
      lines.push(`  ${pad(ex.key, 16)} ${ex.from} → ${ex.to}`);
    }
  }

  lines.push(section('搬迁量'));
  lines.push(`实测        ${pct(migration.ratio, 3)}（按去重键）   ${pct(migration.weightedRatio, 3)}（按请求频次加权）`);
  if (cross) {
    lines.push(`解析值      ${pct(cross.expected.ratio, 3)}（${cross.expected.kind}：${cross.expected.detail}）`);
    lines.push(
      `容差        ±${(cross.tolerance.margin * 100).toFixed(3)} 个百分点` +
        `（z=${r.z}，n=${num(migration.total)}，sd=${(cross.tolerance.sd * 100).toFixed(4)}）`,
    );
    lines.push(
      `互证        ${cross.ok ? '一致' : '不一致'}（差 ${(cross.diff * 100).toFixed(3)} 个百分点，` +
        `相对 ${(cross.relError * 100).toFixed(2)}%）`,
    );
  } else if (r.crossSkipReason) {
    lines.push(`互证        跳过 —— ${r.crossSkipReason}`);
  }
  if (r.lowerBound !== null) {
    lines.push(
      `理论下界    ${pct(r.lowerBound, 3)}（一致性方案扩容 1 个节点至少要搬 1/(n+1)）` +
        `  实测是其 ${(migration.ratio / r.lowerBound).toFixed(2)} 倍`,
    );
  }

  lines.push(section('搬迁矩阵'));
  lines.push(`${pad('从', 14)}${pad('到', 14)}${pad('键数', 10)}占比`);
  for (const cell of migration.matrix) {
    lines.push(
      `${pad(cell.from, 14)}${pad(cell.to, 14)}${pad(num(cell.count), 10)}${pct(cell.count / migration.total, 2)}`,
    );
  }

  lines.push(section('负载均衡（扩容后）'));
  lines.push(
    `max/mean ${balance.maxOverMean.toFixed(3)}   CV ${balance.cv.toFixed(3)}   ` +
      `Gini ${balance.gini.toFixed(4)}   空节点 ${balance.emptyNodes}`,
  );
  lines.push(`${pad('节点', 16)}${pad('键数', 10)}${pad('占比', 10)}${pad('加权占比', 12)}迁入/迁出`);
  for (const p of balance.perNode) {
    const out = migration.perNode.find((x) => x.node === p.node) ?? { movedIn: 0, movedOut: 0 };
    lines.push(
      `${pad(p.node, 16)}${pad(num(p.keys), 10)}${pad(pct(p.share), 10)}${pad(pct(p.weightedShare), 12)}` +
        `${num(out.movedIn)} / ${num(out.movedOut)}`,
    );
  }

  lines.push(section('规则'));
  if (findings.length === 0) {
    lines.push('无');
  } else {
    for (const f of findings) {
      lines.push(`${f.code} ${f.title}（${f.severity}）`);
      lines.push(`  ${f.detail}`);
    }
  }
  return lines.join('\n');
}

export function renderCompare(rows) {
  const lines = [];
  lines.push('shardproof compare');
  lines.push('');
  lines.push(`${pad('方案', 12)}${pad('搬迁', 10)}${pad('解析', 10)}${pad('违例', 10)}${pad('max/mean', 11)}${pad('倍数', 8)}判定`);
  for (const r of rows) {
    lines.push(
      `${pad(r.type, 12)}${pad(pct(r.ratio, 2), 10)}${pad(r.expected === null ? '—' : pct(r.expected, 2), 10)}` +
        `${pad(pct(r.violated, 2), 10)}${pad(r.maxOverMean.toFixed(3), 11)}` +
        `${pad(r.multiple.toFixed(2) + '×', 8)}${r.verdict}`,
    );
  }
  lines.push('');
  lines.push('倍数 = 搬迁量 / 一致性方案理论下界 1/(n+1)；违例 = 从旧节点迁到另一个旧节点的键占比。');
  return lines.join('\n');
}

export function renderMigration(mig) {
  const lines = [];
  lines.push('shardproof migrate');
  lines.push('');
  lines.push(`键数 ${num(mig.total)}   搬迁 ${num(mig.moved)}（${pct(mig.ratio, 3)}）   原地 ${num(mig.stayed)}`);
  lines.push(`加权搬迁 ${pct(mig.weightedRatio, 3)}`);
  lines.push('');
  lines.push(`${pad('从', 14)}${pad('到', 14)}${pad('键数', 10)}${pad('占比', 10)}加权`);
  for (const c of mig.matrix) {
    lines.push(`${pad(c.from, 14)}${pad(c.to, 14)}${pad(num(c.count), 10)}${pad(pct(c.count / mig.total), 10)}${num(c.weight)}`);
  }
  if (mig.examples.length > 0) {
    lines.push('');
    lines.push('搬迁样本');
    for (const e of mig.examples) lines.push(`  ${pad(e.key, 18)}${e.from} → ${e.to}`);
  }
  return lines.join('\n');
}

export function renderBalance(bal) {
  const lines = [];
  lines.push('shardproof balance');
  lines.push('');
  lines.push(`节点 ${bal.nodes}   键数 ${num(bal.total)}   均值 ${bal.mean.toFixed(1)}`);
  lines.push(
    `max/mean ${bal.maxOverMean.toFixed(3)}   min/mean ${bal.minOverMean.toFixed(3)}   ` +
      `CV ${bal.cv.toFixed(3)}   Gini ${bal.gini.toFixed(4)}   空节点 ${bal.emptyNodes}`,
  );
  lines.push(`加权 max/mean ${bal.weightedMaxOverMean.toFixed(3)}`);
  lines.push('');
  lines.push(`${pad('节点', 16)}${pad('键数', 10)}${pad('占比', 10)}${pad('加权', 10)}加权占比`);
  for (const p of bal.perNode) {
    lines.push(`${pad(p.node, 16)}${pad(num(p.keys), 10)}${pad(pct(p.share), 10)}${pad(num(p.weighted), 10)}${pct(p.weightedShare)}`);
  }
  return lines.join('\n');
}

export function renderRules(rules) {
  const lines = ['shardproof rules', ''];
  for (const r of rules) {
    lines.push(`${r.code}  ${r.severity.padEnd(6)}${r.title}`);
    lines.push(`      ${r.why}`);
  }
  return lines.join('\n');
}
