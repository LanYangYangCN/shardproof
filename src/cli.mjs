// src/cli.mjs — 命令行。依赖 analyze / report / rules。
//
// 退出码语义（沿用家族约定）：
//   0 通过    1 发现问题    2 用法错误    3 证据不可信（弃权）

import { readFileSync } from 'node:fs';
import { SCHEME_TYPES, SCHEME_INFO } from './schemes.mjs';
import { DISTRIBUTIONS, generateKeys, parseKeys, dedupe } from './keys.mjs';
import { runAnalysis } from './analyze.mjs';
import { RULES } from './verdict.mjs';
import { renderAnalyze, renderCompare, renderMigration, renderBalance, renderRules } from './report.mjs';

const USAGE = `shardproof — 离线证明分片方案的一致性、扩容迁移量与负载均衡

用法
  shardproof <命令> [选项]

命令
  analyze       完整分析：一致性 + 搬迁量 + 均衡度 + 结论
  compare       同一组节点下对比多个方案
  migrate       只看搬迁矩阵
  consistency   只看一致性检验
  balance       只看负载均衡
  keys          生成键样本（便于固化夹具）
  rules         列出规则码

选项
  --scheme <type>         方案：${SCHEME_TYPES.join(' | ')}（analyze/migrate/consistency/balance）
  --schemes <list>        compare 用的方案列表，逗号分隔
  --nodes <list>          扩容前节点，逗号分隔
  --add <name>            新加入的节点
  --at <index>            插入位置，默认末尾（jump 方案只允许末尾）
  --keys <n>              合成键数量，默认 50000
  --keys-file <path>      从文件读键（一行一个，或 JSON 数组）
  --distribution <name>   合成键分布：${DISTRIBUTIONS.join(' | ')}，默认 uniform
  --seed <n>              合成键随机种子，默认 7
  --vnodes <n>            ring 的虚拟节点数，默认 160
  --table-size <n>        maglev 的查找表大小（质数），默认 65537
  --min-sample <n>        最小样本量，默认 2000
  --max-imbalance <f>     失衡阈值 max/mean，默认 1.5
  --z <f>                 互证容差的 z 值，默认 4
  --json                  输出 JSON
  --help                  显示本帮助

退出码
  analyze / compare   0 通过   1 发现问题   2 用法错误   3 证据不可信
  migrate / balance   成功即 0（只描述这批键，不对总体下结论）
  consistency         0 无违例   1 有违例   3 样本不足

示例
  shardproof analyze --scheme modulo --nodes a,b,c --add d
  shardproof compare --schemes modulo,ring,rendezvous,jump,maglev --nodes a,b,c --add d
  shardproof analyze --scheme ring --nodes a,b,c --add d --distribution zipf --json
`;

function parseFlags(args) {
  const out = new Map();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) throw new Error(`无法识别的参数：${a}`);
    const eq = a.indexOf('=');
    if (eq > 0) {
      out.set(a.slice(2, eq), a.slice(eq + 1));
      continue;
    }
    const key = a.slice(2);
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out.set(key, true);
    } else {
      out.set(key, next);
      i++;
    }
  }
  return out;
}

function intFlag(flags, name, dflt) {
  const v = flags.get(name);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`--${name} 需要整数，收到 ${v}`);
  return n;
}

function floatFlag(flags, name, dflt) {
  const v = flags.get(name);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} 需要数字，收到 ${v}`);
  return n;
}

function listFlag(flags, name) {
  const v = flags.get(name);
  if (typeof v !== 'string') throw new Error(`缺少 --${name}`);
  const arr = v.split(',').map((s) => s.trim()).filter(Boolean);
  if (arr.length === 0) throw new Error(`--${name} 不能为空`);
  return arr;
}

function buildKeys(flags) {
  const file = flags.get('keys-file');
  if (typeof file === 'string') {
    const raw = readFileSync(file, 'utf8');
    const keys = parseKeys(raw);
    return { keys, weights: new Array(keys.length).fill(1), sample: { distribution: 'file', seed: 0, distinct: new Set(keys).size, samples: keys.length, file } };
  }
  const count = intFlag(flags, 'keys', 50000);
  const distribution = flags.get('distribution') ?? 'uniform';
  if (!DISTRIBUTIONS.includes(distribution)) throw new Error(`未知分布：${distribution}`);
  const seed = intFlag(flags, 'seed', 7);
  const g = generateKeys({ count, distribution, seed });
  return { keys: g.keys, weights: g.weights, sample: g };
}

function commonOpts(flags) {
  return {
    vnodes: intFlag(flags, 'vnodes', 160),
    tableSize: intFlag(flags, 'table-size', 65537),
    minSample: intFlag(flags, 'min-sample', 2000),
    maxImbalance: floatFlag(flags, 'max-imbalance', 1.5),
    z: floatFlag(flags, 'z', 4),
  };
}

function toJson(r) {
  return JSON.stringify(
    {
      scheme: r.scheme.type,
      nodes: r.scheme.nodes,
      newNode: r.newNode,
      newNodeIdx: r.newNodeIdx,
      sample: r.sample,
      verdict: r.verdict,
      exitCode: r.exitCode,
      consistency: {
        total: r.consistency.total,
        stayed: r.consistency.stayed,
        movedToNew: r.consistency.movedToNew,
        violated: r.consistency.violated,
        violatedRatio: r.consistency.violatedRatio,
        examples: r.consistency.examples,
      },
      migration: {
        total: r.migration.total,
        moved: r.migration.moved,
        ratio: r.migration.ratio,
        weightedRatio: r.migration.weightedRatio,
        matrix: r.migration.matrix,
        perNode: r.migration.perNode,
      },
      balance: {
        maxOverMean: r.balance.maxOverMean,
        weightedMaxOverMean: r.balance.weightedMaxOverMean,
        cv: r.balance.cv,
        gini: r.balance.gini,
        emptyNodes: r.balance.emptyNodes,
        perNode: r.balance.perNode,
      },
      crosscheck: r.cross
        ? {
            expected: r.cross.expected.ratio,
            expectedKind: r.cross.expected.kind,
            measured: r.cross.measured,
            margin: r.cross.tolerance.margin,
            status: r.cross.status,
            ok: r.cross.ok,
          }
        : null,
      lowerBound: r.lowerBound,
      crossSkipReason: r.crossSkipReason ?? null,
      findings: r.findings,
    },
    null,
    2,
  );
}

function need(flags, name) {
  const v = flags.get(name);
  if (typeof v !== 'string') throw new Error(`缺少 --${name}`);
  return v;
}

export function main(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  const flags = parseFlags(argv.slice(1));
  if (flags.get('help')) {
    process.stdout.write(USAGE);
    return 0;
  }

  if (cmd === 'rules') {
    process.stdout.write(renderRules(RULES) + '\n');
    return 0;
  }

  if (cmd === 'keys') {
    const { keys } = buildKeys(flags);
    process.stdout.write(keys.join('\n') + '\n');
    return 0;
  }

  // 命令合法性必须在解析其它参数之前判：否则 `shardproof frobnicate` 会先报「缺少 --nodes」，
  // 让人以为参数写错了，实际是命令写错了。
  if (!['analyze', 'compare', 'migrate', 'consistency', 'balance'].includes(cmd)) {
    throw new Error(`未知命令：${cmd}`);
  }

  const nodes = listFlag(flags, 'nodes');
  const newNode = need(flags, 'add');
  const at = flags.get('at') === undefined ? undefined : intFlag(flags, 'at', nodes.length);
  const common = commonOpts(flags);

  if (cmd === 'compare') {
    const types = listFlag(flags, 'schemes');
    const { keys, weights, sample } = buildKeys(flags);
    const rows = [];
    let worst = 0;
    for (const type of types) {
      if (!SCHEME_INFO[type]) throw new Error(`未知方案：${type}`);
      const r = runAnalysis({ type, nodes, newNode, at, keys, weights, sample, ...common });
      rows.push({
        type,
        ratio: r.migration.ratio,
        expected: r.cross ? r.cross.expected.ratio : null,
        violated: r.consistency.violatedRatio,
        maxOverMean: r.balance.maxOverMean,
        multiple: r.migration.ratio / r.lowerBound,
        verdict: r.verdict,
        exitCode: r.exitCode,
      });
      if (r.exitCode > worst) worst = r.exitCode;
    }
    if (flags.get('json')) {
      process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    } else {
      process.stdout.write(renderCompare(rows) + '\n');
    }
    return worst;
  }

  const type = need(flags, 'scheme');
  if (!SCHEME_INFO[type]) throw new Error(`未知方案：${type}`);
  const { keys, weights, sample } = buildKeys(flags);
  const r = runAnalysis({ type, nodes, newNode, at, keys, weights, sample, ...common });

  const json = Boolean(flags.get('json'));
  const emit = (text) => process.stdout.write(text + '\n');

  if (cmd === 'migrate') {
    // 描述型命令：矩阵就是「这批键」的完整普查，不对总体做推断，所以不继承弃权码。
    // 否则 1000 个键的 migrate 会退出 3，而屏幕上没有任何一行解释为什么 —— 那是误报。
    emit(json ? toJson(r) : renderMigration(r.migration));
    return 0;
  }

  if (cmd === 'consistency') {
    const c = r.consistency;
    if (json) {
      emit(toJson(r));
      return c.violated === 0 ? 0 : 1;
    }
    emit(
      `严格一致性 ${c.verdict === 'consistent' ? '通过' : '违反'}：` +
        `违例 ${c.violated} / ${c.total}（${(c.violatedRatio * 100).toFixed(2)}%），` +
        `迁入新节点 ${c.movedToNew}（${((c.movedToNew / c.total) * 100).toFixed(2)}%）`,
    );
    if (r.migration.total < common.minSample) {
      // 「没看到违例」不等于「没有违例」。样本不足时弃权，而不是报通过。
      emit(`证据不足：只有 ${r.migration.total} 个键，少于 --min-sample ${common.minSample}`);
      return 3;
    }
    return c.violated === 0 ? 0 : 1;
  }

  if (cmd === 'balance') {
    emit(json ? toJson(r) : renderBalance(r.balance));
    return 0;
  }

  emit(json ? toJson(r) : renderAnalyze(r));
  return r.exitCode;
}
