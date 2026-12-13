// examples/demo.mjs — 离线演示，不联网、不读仓库外文件。
//
// 断言口径：断言到枚举值（verdict）与具体 ruleId，不断言「有输出」「非空」。
// 理由：一个只断言「跑出了东西」的 demo，在结论反了的时候照样绿。

import assert from 'node:assert/strict';
import { createScheme, SCHEME_TYPES } from '../src/schemes.mjs';
import { generateKeys } from '../src/keys.mjs';
import { runAnalysis } from '../src/analyze.mjs';
import { balanceReport } from '../src/balance.mjs';
import { VERDICTS } from '../src/verdict.mjs';
import { renderCompare } from '../src/report.mjs';

const NODES = ['cache-a', 'cache-b', 'cache-c'];
const NEW = 'cache-d';
let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, msg);
  checks++;
}
function head(title) {
  console.log(`\n${title}\n${'='.repeat(60)}`);
}

// ── 场景 1：同一组节点，五种方案的搬迁代价 ────────────────────────────
head('场景 1 · 同一组节点扩容，五种方案各要搬多少');
{
  const { keys } = generateKeys({ count: 50000, distribution: 'uniform', seed: 7 });
  const rows = [];
  for (const type of SCHEME_TYPES) {
    const r = runAnalysis({ type, nodes: NODES, newNode: NEW, keys, minSample: 2000 });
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
  }
  console.log(renderCompare(rows));

  const mod = rows.find((r) => r.type === 'modulo');
  const ring = rows.find((r) => r.type === 'ring');
  const rdv = rows.find((r) => r.type === 'rendezvous');
  const jump = rows.find((r) => r.type === 'jump');
  const mag = rows.find((r) => r.type === 'maglev');

  eq(mod.verdict, VERDICTS.NON_CONSISTENT, '取模必须被判为不满足一致性');
  eq(mod.exitCode, 1, '取模应退出 1');
  for (const r of [ring, rdv, jump, mag]) {
    eq(r.verdict, VERDICTS.HEALTHY, `${r.type} 应判为 HEALTHY`);
    eq(r.exitCode, 0, `${r.type} 应退出 0`);
  }
  ok(mod.ratio > 0.7, `取模搬迁应超过 70%，实际 ${mod.ratio}`);
  for (const r of [ring, rdv, jump, mag]) {
    ok(r.ratio < 0.3, `${r.type} 搬迁应低于 30%，实际 ${r.ratio}`);
  }
  ok(mod.violated > 0.4, `取模的旧→旧搬迁应超过 40%，实际 ${mod.violated}`);
  for (const r of [ring, rdv, jump, mag]) {
    eq(r.violated, 0, `${r.type} 不该有旧→旧搬迁`);
  }
  ok(mod.multiple > 2.9, `取模的搬迁代价应约为下界的 3 倍，实际 ${mod.multiple.toFixed(2)}`);
}

// ── 场景 2：违例是可复现的具体键，不是一句「有违例」 ─────────────────
head('场景 2 · 取模方案的违例反例（可直接拿去写回归测试）');
{
  const { keys } = generateKeys({ count: 20000, distribution: 'uniform', seed: 3 });
  const r = runAnalysis({ type: 'modulo', nodes: NODES, newNode: NEW, keys });
  eq(r.verdict, VERDICTS.NON_CONSISTENT, '场景 2 的判定应为 NON-CONSISTENT');
  ok(r.consistency.examples.length > 0, '必须给出反例');
  const ex = r.consistency.examples[0];
  console.log(`  反例：${ex.key}   ${ex.from} → ${ex.to}`);
  const before = createScheme({ type: 'modulo', nodes: NODES });
  const after = createScheme({ type: 'modulo', nodes: [...NODES, NEW] });
  eq(before.nodes[before.locateIdx(ex.key)], ex.from, '反例的起点应能被独立复现');
  eq(after.nodes[after.locateIdx(ex.key)], ex.to, '反例的终点应能被独立复现');
  ok(!NODES.includes(ex.to) || ex.to !== NEW, '反例的终点不能是新节点');
  const codes = r.findings.map((f) => f.code);
  ok(codes.includes('SP001'), '必须报 SP001');
  ok(codes.includes('SP040'), '必须同时报 SP040（代价倍数）');
}

// ── 场景 3：偏斜键下，数据搬迁率与命中率损失不是一回事 ───────────────
head('场景 3 · 偏斜键：搬的数据不多，掉的命中率更多');
{
  const u = generateKeys({ count: 40000, distribution: 'uniform', seed: 9 });
  const z = generateKeys({ count: 40000, distribution: 'zipf', seed: 9 });
  const ru = runAnalysis({ type: 'rendezvous', nodes: NODES, newNode: NEW, keys: u.keys, weights: u.weights });
  const rz = runAnalysis({
    type: 'rendezvous',
    nodes: NODES,
    newNode: NEW,
    keys: z.keys,
    weights: z.weights,
    sample: z,
  });
  console.log(`  均匀：去重搬迁 ${(ru.migration.ratio * 100).toFixed(2)}%   加权 ${(ru.migration.weightedRatio * 100).toFixed(2)}%`);
  console.log(`  偏斜：去重搬迁 ${(rz.migration.ratio * 100).toFixed(2)}%   加权 ${(rz.migration.weightedRatio * 100).toFixed(2)}%`);
  eq(ru.verdict, VERDICTS.HEALTHY, '均匀场景应 HEALTHY');
  eq(rz.verdict, VERDICTS.HEALTHY, '偏斜场景应 HEALTHY');
  ok(
    Math.abs(rz.migration.weightedRatio - rz.migration.ratio) > 0.005,
    '偏斜下两个口径必须分开，否则「只搬了 25% 的键」会掩盖命中率损失',
  );
}

// ── 场景 4：虚拟节点数就是均衡度旋钮 ────────────────────────────────
head('场景 4 · 虚拟节点数对均衡的影响（同一批键）');
{
  const { keys } = generateKeys({ count: 30000, distribution: 'uniform', seed: 4 });
  const nodes = ['a', 'b', 'c', 'd'];
  const series = [];
  // 取 4 个种子的均值：单一种子的点位分布本身有 ±0.15 的抖动，
  // 只看一次会出现「vnodes=32 比 vnodes=8 还差」这种由运气造成的反序。
  for (const vnodes of [2, 8, 32, 160, 1000]) {
    const xs = [0, 1, 2, 3].map(
      (seed) => balanceReport({ scheme: createScheme({ type: 'ring', nodes, vnodes, seed }), keys }).maxOverMean,
    );
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    series.push({ vnodes, mean, lo: Math.min(...xs), hi: Math.max(...xs) });
    console.log(
      `  vnodes=${String(vnodes).padStart(4)}   max/mean 均值 ${mean.toFixed(3)}   ` +
        `区间 ${Math.min(...xs).toFixed(3)}–${Math.max(...xs).toFixed(3)}`,
    );
  }
  ok(series[0].mean > series[1].mean, 'vnodes=2 应比 vnodes=8 更失衡');
  ok(series[1].mean > series[3].mean, 'vnodes=8 应比 vnodes=160 更失衡');
  ok(series[3].mean > series[4].mean, 'vnodes=160 应比 vnodes=1000 更失衡');
  ok(series[4].mean < 1.06, `vnodes=1000 的 max/mean 均值 ${series[4].mean.toFixed(3)} 仍偏高`);
  ok(series[1].hi > series[3].hi, '小 vnodes 的抖动区间上界应更高（说明单次测量不可信）');
}

// ── 场景 5：样本太少时弃权，而不是给一个「看起来通过」的结论 ──────────
head('场景 5 · 样本不足时弃权（退出码 3）');
{
  const { keys } = generateKeys({ count: 80, distribution: 'uniform', seed: 1 });
  const r = runAnalysis({ type: 'ring', nodes: NODES, newNode: NEW, keys });
  eq(r.verdict, VERDICTS.UNVERIFIED, '小样本应判为 UNVERIFIED');
  eq(r.exitCode, 3, '证据不足必须退出 3，不能与「通过」混淆');
  ok(r.findings.some((f) => f.code === 'SP021'), '必须报 SP021');
}

// ── 场景 6：jump 的桶序约束是硬约束 ────────────────────────────────
head('场景 6 · jump 只允许尾部追加，中间插入会全量重排');
{
  const { keys } = generateKeys({ count: 20000, distribution: 'uniform', seed: 5 });
  const tail = runAnalysis({ type: 'jump', nodes: NODES, newNode: NEW, keys });
  eq(tail.verdict, VERDICTS.HEALTHY, '尾部追加应 HEALTHY');
  const mid = runAnalysis({ type: 'jump', nodes: NODES, newNode: NEW, at: 1, keys });
  eq(mid.verdict, VERDICTS.NON_CONSISTENT, '中间插入应判为 NON-CONSISTENT');
  ok(mid.findings.some((f) => f.code === 'SP031'), '必须报 SP031');
  eq(mid.cross, null, '前提不成立时互证应被跳过，而不是判成「不一致」');
  ok(mid.consistency.violatedRatio > 0.3, `中间插入的旧→旧搬迁应超过 30%，实际 ${mid.consistency.violatedRatio}`);
}

console.log(`\n全部 ${checks} 项断言通过。`);
