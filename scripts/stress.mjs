#!/usr/bin/env node
// scripts/stress.mjs — 规模压测。
//
// 压测的目的不是「跑得快不快」，是回答三个会毁掉结论的问题：
//   1. 样本量翻倍时，结论会不会跟着变？（结论随样本漂移 = 这个数不能用来做决策）
//   2. 节点数上到几十个时，定位还对不对、矩阵还守恒吗？
//   3. 同样的输入跑两遍，输出是不是逐字节相同？（不确定就不可复核）
//
// 这里的时间断言故意给得很松（只兜 O(n²) 这种灾难），因为绝对耗时跟机器有关，
// 卡得紧只会让人把脚本删掉。

import { runAnalysis } from '../src/analyze.mjs';
import { createScheme, locateMany, SCHEME_TYPES } from '../src/schemes.mjs';
import { generateKeys } from '../src/keys.mjs';

const NODES = ['cache-a', 'cache-b', 'cache-c'];
const SIZES = [5000, 10000, 20000, 40000];

const problems = [];
const add = (msg) => problems.push(msg);

const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms

function analyze(type, keys, extra = {}) {
  const t0 = now();
  const r = runAnalysis({ type, nodes: NODES, newNode: 'cache-d', keys, ...extra });
  return { r, ms: now() - t0 };
}

console.log('shardproof stress');
console.log('');
console.log(`规模扫描：${SCHEME_TYPES.join(' / ')}，键数 ${SIZES.join(' → ')}`);
console.log('');

// ── 1. 规模扫描 ─────────────────────────────────────────────────────────
const header = `${'方案'.padEnd(12)}${SIZES.map((s) => String(s).padStart(14)).join('')}`;
console.log(header);
console.log('-'.repeat(header.length + 8));

for (const type of SCHEME_TYPES) {
  const cells = [];
  let worstDrift = 0;
  for (const size of SIZES) {
    const { keys } = generateKeys({ count: size, distribution: 'uniform', seed: 7 });
    const { r, ms } = analyze(type, keys);

    if (!r.cross) {
      add(`${type} n=${size}：互证被跳过（${r.crossSkipReason}），规模结论无从验证`);
      cells.push('跳过');
      continue;
    }
    if (!r.cross.ok) {
      add(
        `${type} n=${size}：互证不一致 —— 实测 ${(r.migration.ratio * 100).toFixed(3)}%` +
          ` vs 解析 ${(r.cross.expected.ratio * 100).toFixed(3)}%，超出容差 ±${(r.cross.tolerance.margin * 100).toFixed(3)}`,
      );
    }

    // 矩阵守恒：所有格子的键数加起来必须等于总数
    const sum = r.migration.matrix.reduce((a, c) => a + c.count, 0);
    if (sum !== r.migration.total) add(`${type} n=${size}：矩阵只覆盖 ${sum}/${r.migration.total} 个键`);

    if (ms > 30000) add(`${type} n=${size}：单次分析 ${ms.toFixed(0)}ms，超过 30s 上限（疑似 O(n²)）`);
    cells.push(`${(r.migration.ratio * 100).toFixed(2)}% ${ms.toFixed(0)}ms`);
    worstDrift = Math.max(worstDrift, Math.abs(r.cross.diff));
  }

  // 结论漂移：最大规模与最小规模的实测搬迁率之差，不能超过最大规模容差的两倍
  const { keys: bigKeys } = generateKeys({ count: SIZES[SIZES.length - 1], distribution: 'uniform', seed: 7 });
  const { keys: smallKeys } = generateKeys({ count: SIZES[0], distribution: 'uniform', seed: 7 });
  const big = runAnalysis({ type, nodes: NODES, newNode: 'cache-d', keys: bigKeys });
  const small = runAnalysis({ type, nodes: NODES, newNode: 'cache-d', keys: smallKeys });
  const drift = Math.abs(big.migration.ratio - small.migration.ratio);
  const allowed = 2 * (big.cross?.tolerance.margin ?? 0) + 1 / SIZES[0];
  if (drift > allowed) {
    add(
      `${type}：搬迁率随样本量漂移 ${(drift * 100).toFixed(3)} 个百分点，` +
        `超过允许的 ${(allowed * 100).toFixed(3)}（结论不稳定）`,
    );
  }

  console.log(`${type.padEnd(12)}${cells.map((c) => c.padStart(14)).join('')}   漂移 ${(drift * 100).toFixed(2)}pp`);
}

console.log('');

// ── 2. 节点规模：几十个节点时还能不能算 ─────────────────────────────────
console.log('节点规模（rendezvous / ring，20000 键，末尾加一个节点）');
console.log('');
for (const n of [4, 16, 64]) {
  const nodes = Array.from({ length: n }, (_, i) => `node-${String(i).padStart(2, '0')}`);
  const { keys } = generateKeys({ count: 20000, distribution: 'uniform', seed: 3 });
  for (const type of ['rendezvous', 'ring']) {
    const t0 = now();
    const r = runAnalysis({ type, nodes, newNode: `node-${n}`, keys, vnodes: 64 });
    const ms = now() - t0;
    const ok = r.cross ? r.cross.ok : false;
    if (!ok) add(`${type} ${n} 节点：互证不通过（${r.cross ? '差值超容差' : r.crossSkipReason}）`);
    if (r.consistency.violated > 0) add(`${type} ${n} 节点：出现 ${r.consistency.violated} 个违例，一致性被破坏`);
    console.log(
      `  ${type.padEnd(11)}${String(n).padStart(3)} 节点   搬迁 ${(r.migration.ratio * 100).toFixed(2)}%` +
        `   理论 ${(r.lowerBound * 100).toFixed(2)}%   max/mean ${r.balance.maxOverMean.toFixed(3)}   ${ms.toFixed(0)}ms`,
    );
  }
}
console.log('');

// ── 3. 确定性：同输入两遍必须逐字节相同 ─────────────────────────────────
for (const type of SCHEME_TYPES) {
  const { keys } = generateKeys({ count: 20000, distribution: 'uniform', seed: 5 });
  const a = runAnalysis({ type, nodes: NODES, newNode: 'cache-d', keys });
  const b = runAnalysis({ type, nodes: NODES, newNode: 'cache-d', keys });
  const ja = JSON.stringify(a.migration) + JSON.stringify(a.balance) + a.verdict;
  const jb = JSON.stringify(b.migration) + JSON.stringify(b.balance) + b.verdict;
  if (ja !== jb) add(`${type}：同样的输入跑两遍结果不同（不可复核）`);
}
console.log('确定性：五个方案各跑两遍，输出逐字节相同');
console.log('');

// ── 4. 批量定位的快路径必须与逐键定位一致 ───────────────────────────────
for (const type of SCHEME_TYPES) {
  const scheme = createScheme({ type, nodes: NODES, vnodes: 64, tableSize: 8191 });
  const { keys } = generateKeys({ count: 20000, distribution: 'zipf', seed: 8 });
  const bulk = locateMany(scheme, keys);
  for (let i = 0; i < keys.length; i++) {
    if (bulk[i] !== scheme.locateIdx(keys[i])) {
      add(`${type}：locateMany 与 locateIdx 在第 ${i} 个键上不一致`);
      break;
    }
  }
}
console.log('快路径：locateMany 与逐键 locateIdx 在 20000 个偏斜键上完全一致');
console.log('');

// ── 5. 偏斜键：双口径都必须落在 (0, 1] ──────────────────────────────────
{
  const g = generateKeys({ count: 40000, distribution: 'zipf', seed: 9 });
  const r = runAnalysis({ type: 'rendezvous', nodes: NODES, newNode: 'cache-d', keys: g.keys, weights: g.weights });
  const { ratio, weightedRatio } = r.migration;
  for (const [name, v] of [['去重搬迁率', ratio], ['加权搬迁率', weightedRatio]]) {
    if (!(v > 0 && v <= 1)) add(`偏斜键下${name} = ${v}，不在 (0, 1] 内`);
  }
  console.log(
    `偏斜键：去重 ${(ratio * 100).toFixed(2)}%   加权 ${(weightedRatio * 100).toFixed(2)}%` +
      `   （加权 ${weightedRatio > ratio ? '高于' : '不高于'}去重 —— 偏斜越强，差距越大）`,
  );
}
console.log('');

if (problems.length === 0) {
  console.log('全部不变量成立：结论不随规模漂移，矩阵守恒，输出可复核。');
  process.exit(0);
}

console.log(`发现 ${problems.length} 个问题：`);
for (let i = 0; i < problems.length; i++) console.log(`  ${i + 1}. ${problems[i]}`);
process.exit(1);
