// src/verdict.mjs — 规则表与结论分级。纯叶子模块（零内部 import）。
//
// 两层结论模型（沿用家族既有做法）：
//   证据层：SP020 / SP021 —— 数字本身不可信时，任何结论都不该给
//   判定层：SP001 / SP040 / SP010 …
// 证据层优先。把「算不出来」混进「算出来是坏的」，会让人去修一个不存在的问题。

export const RULES = [
  {
    code: 'SP001',
    severity: 'error',
    title: '违反严格一致性',
    why: '加入新节点后，原本归属旧节点的键被重新分配给了另一个旧节点。这会让扩容期间缓存大范围失效。',
  },
  {
    code: 'SP010',
    severity: 'error',
    title: '节点负载失衡',
    why: '最大节点负载超过均值的阈值倍数。热点节点会先于集群整体打满。',
  },
  {
    code: 'SP011',
    severity: 'warn',
    title: '存在分不到键的节点',
    why: '扩容后仍有节点一个键都没拿到，等于白加机器。',
  },
  {
    code: 'SP012',
    severity: 'warn',
    title: '加权负载失衡',
    why: '按请求频次加权后失衡更严重 —— 热点键集中在少数节点上，命中率与延迟都会受影响。',
  },
  {
    code: 'SP020',
    severity: 'info',
    title: '解析值与模拟值不一致',
    why: '两条独立推导给出不同结果，说明至少有一条错了。此时任何搬迁量数字都不可信，必须弃权。',
  },
  {
    code: 'SP021',
    severity: 'info',
    title: '样本量不足',
    why: '键数太少，容差比要判定的差异还大。此时「通过」只是噪声。',
  },
  {
    code: 'SP030',
    severity: 'warn',
    title: '虚拟节点过少',
    why: '环上点位稀疏，负载方差大，个别节点可能拿到数倍于均值的键。',
  },
  {
    code: 'SP031',
    severity: 'error',
    title: '节点顺序非追加',
    why: 'Jump Consistent Hash 的桶号就是节点下标。在中间插入或重排会让几乎所有键重新映射。',
  },
  {
    code: 'SP040',
    severity: 'warn',
    title: '搬迁量高于一致性方案的理论下界',
    why: '满足一致性的方案扩容时只需搬迁 1/(n+1) 的键。高出的倍数就是这次扩容多付的代价。',
  },
];

export const RULE_BY_CODE = new Map(RULES.map((r) => [r.code, r]));

export const VERDICTS = {
  HEALTHY: 'HEALTHY',
  SUBOPTIMAL: 'SUBOPTIMAL',
  NON_CONSISTENT: 'NON-CONSISTENT',
  UNVERIFIED: 'UNVERIFIED',
};

/** 前 n 个元素是否与 after 的前缀逐项相同（jump 方案的前提） */
export function checkAppendOnly(before, after) {
  if (after.length <= before.length) return { appendOnly: false, firstDiff: 0 };
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) return { appendOnly: false, firstDiff: i };
  }
  return { appendOnly: true, firstDiff: -1 };
}

function finding(code, detail, evidence) {
  const rule = RULE_BY_CODE.get(code);
  if (!rule) throw new Error(`未登记的规则码：${code}`);
  return { code, severity: rule.severity, title: rule.title, detail, evidence };
}

/**
 * @param {object} ctx
 * @param {object} ctx.scheme 扩容前方案
 * @param {object} ctx.next 扩容后方案
 * @param {object} ctx.consistency
 * @param {object} ctx.migration
 * @param {object} ctx.crosscheck
 * @param {object} ctx.balance 扩容后的负载
 * @param {object} ctx.opts {minSample, maxImbalance, lowerBound}
 */
export function evaluate(ctx) {
  const { scheme, next, consistency, migration, crosscheck, balance } = ctx;
  const opts = ctx.opts ?? {};
  const minSample = opts.minSample ?? 2000;
  const maxImbalance = opts.maxImbalance ?? 1.5;
  const findings = [];
  const sample = migration.total;

  if (sample < minSample) {
    const margin = crosscheck?.tolerance?.margin;
    findings.push(
      finding(
        'SP021',
        `只有 ${sample} 个键，少于要求的 ${minSample} 个；` +
          (margin === undefined
            ? '容差无法计算。'
            : `容差半宽为 ${(margin * 100).toFixed(3)} 个百分点。`),
        { sample, minSample },
      ),
    );
  }

  if (crosscheck && !crosscheck.ok) {
    findings.push(
      finding(
        'SP020',
        `解析值 ${(crosscheck.expected.ratio * 100).toFixed(4)}%（${crosscheck.expected.detail}）` +
          ` 与模拟值 ${(crosscheck.measured * 100).toFixed(4)}% 相差 ${(Math.abs(crosscheck.diff) * 100).toFixed(4)} 个百分点，` +
          `超出容差 ±${(crosscheck.tolerance.margin * 100).toFixed(4)}。`,
        {
          expected: crosscheck.expected.ratio,
          measured: crosscheck.measured,
          margin: crosscheck.tolerance.margin,
          status: crosscheck.status,
        },
      ),
    );
  }

  if (consistency.violated > 0) {
    findings.push(
      finding(
        'SP001',
        `${consistency.violated} / ${consistency.total} 个键（${(consistency.violatedRatio * 100).toFixed(2)}%）` +
          `从旧节点迁到了另一个旧节点；只有 ${consistency.movedToNew} 个键迁入新节点。`,
        { ...consistency },
      ),
    );
  }

  if (balance.emptyNodes > 0) {
    findings.push(
      finding('SP011', `${balance.emptyNodes} 个节点分不到任何键。`, { emptyNodes: balance.emptyNodes }),
    );
  }

  if (balance.maxOverMean > maxImbalance) {
    findings.push(
      finding(
        'SP010',
        `最热节点负载是均值的 ${balance.maxOverMean.toFixed(2)} 倍，超过阈值 ${maxImbalance}。`,
        { maxOverMean: balance.maxOverMean, threshold: maxImbalance },
      ),
    );
  }

  if (balance.weightedMaxOverMean > maxImbalance && balance.weightedMaxOverMean > balance.maxOverMean + 0.05) {
    findings.push(
      finding(
        'SP012',
        `按请求频次加权后，最热节点是均值的 ${balance.weightedMaxOverMean.toFixed(2)} 倍（按去重键算是 ${balance.maxOverMean.toFixed(2)} 倍）。`,
        { weightedMaxOverMean: balance.weightedMaxOverMean, maxOverMean: balance.maxOverMean },
      ),
    );
  }

  if (scheme.type === 'ring' && (scheme.params.vnodes ?? 0) < 32) {
    findings.push(
      finding(
        'SP030',
        `虚拟节点只有 ${scheme.params.vnodes} 个，环上点位过稀。建议 ≥ 160。`,
        { vnodes: scheme.params.vnodes },
      ),
    );
  }

  if (scheme.type === 'jump') {
    const order = checkAppendOnly(scheme.nodes, next.nodes);
    if (!order.appendOnly) {
      findings.push(
        finding(
          'SP031',
          `节点列表不是「尾部追加」：第 ${order.firstDiff} 位起顺序变了。Jump 的桶号即下标，重排会让映射整体失效。`,
          order,
        ),
      );
    }
  }

  if (typeof opts.lowerBound === 'number' && opts.lowerBound > 0) {
    const ratio = migration.ratio;
    const margin = crosscheck?.tolerance?.margin ?? 0;
    if (ratio > opts.lowerBound * 1.5 + margin) {
      findings.push(
        finding(
          'SP040',
          `搬迁 ${(ratio * 100).toFixed(2)}% 的键，是一致性方案理论下界 ${(opts.lowerBound * 100).toFixed(2)}% 的 ` +
            `${(ratio / opts.lowerBound).toFixed(2)} 倍。`,
          { ratio, lowerBound: opts.lowerBound, multiple: ratio / opts.lowerBound },
        ),
      );
    }
  }

  const evidenceBroken = findings.some((f) => f.code === 'SP020' || f.code === 'SP021');
  const blocking = findings.filter((f) => f.severity === 'error' || f.severity === 'warn');

  let verdict;
  if (evidenceBroken) verdict = VERDICTS.UNVERIFIED;
  else if (findings.some((f) => f.code === 'SP001' || f.code === 'SP031')) verdict = VERDICTS.NON_CONSISTENT;
  else if (findings.some((f) => f.code === 'SP040')) verdict = VERDICTS.SUBOPTIMAL;
  else verdict = VERDICTS.HEALTHY;

  let exitCode = 0;
  if (evidenceBroken) exitCode = 3;
  else if (blocking.length > 0) exitCode = 1;

  return { verdict, exitCode, findings };
}
