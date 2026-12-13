#!/usr/bin/env node
// scripts/mutate.mjs — 变异测试：往实现里注入一个错，看测试会不会红。
//
// 三条硬规则：
//   1. **先断言基线全绿**。基线本来就有红用例时，每个变异都会被算成「抓住」，
//      整张报表全是绿的，而它什么都没证明。
//   2. **在副本里改**。直接改 src/ 再还原，中途被打断就留下一棵坏树，
//      下次跑测试会莫名其妙地红，而人找不到原因。
//   3. **注入必须精确命中一次**。find 字符串出现 0 次（代码改过）或 2 次（不唯一）
//      都算「注入失败」，不能算「被抓住」—— 那是最容易骗过自己的一步。
//
// 判据：跑完整套测试，只要有一套变红就算抓住。只跑「相关」的那个测试文件会漏掉
// 共享下游（比如 bounds 的容差错了，红的是 crosscheck 的用例）。

import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', 'node_modules']);

const MUTANTS = [
  // ── 哈希：改一位常量，所有下游都会错 ──────────────────────────────
  {
    id: 'H-01',
    file: 'src/hash.mjs',
    find: 'const c1 = 0xcc9e2d51;',
    replace: 'const c1 = 0xcc9e2d52;',
    why: 'MurmurHash3 的混合常量 c1 改一位',
  },
  {
    id: 'H-02',
    file: 'src/hash.mjs',
    find: 'h = Math.imul(h, 0x85ebca6b) >>> 0;',
    replace: 'h = Math.imul(h, 0x85ebca6c) >>> 0;',
    why: 'finalization 的雪崩常量改一位',
  },

  // ── 方案：解析侧与定位侧各挑一处 ──────────────────────────────────
  {
    id: 'S-01',
    file: 'src/schemes.mjs',
    find: '      if (i === 0) arc += RING_SPACE - positions[total - 1];',
    replace: '      if (i === 0) arc += 0n;',
    why: '环弧长漏掉绕回段（(pos[last], 2^64) 归点 0）',
  },
  {
    id: 'S-02',
    file: 'src/schemes.mjs',
    find: 'ratio: 1 - g / m,',
    replace: 'ratio: 1 - g / n,',
    why: '取模公式把 m 写成 n（同余不动点比例算错）',
  },
  {
    id: 'S-03',
    file: 'src/schemes.mjs',
    find: 'j = ((b + 1n) * (1n << 31n)) / denom;',
    replace: 'j = ((b + 1n) * (1n << 30n)) / denom;',
    why: 'Jump 的桶跳跃位宽少一位',
  },
  {
    id: 'S-04',
    file: 'src/schemes.mjs',
    find: 'const pos = (offsets[i] + round * skips[i]) % M;',
    replace: 'const pos = (offsets[i] + round * skips[i]) % (M - 1);',
    why: 'Maglev 的置换落到 M-1 而不是 M（最后几槽填不满）',
  },

  // ── 判据：一致性与搬迁口径 ────────────────────────────────────────
  {
    id: 'C-01',
    file: 'src/consistency.mjs',
    find: '    if (to === newNode) {',
    replace: '    if (to === newNode && from === newNode) {',
    why: '把所有搬迁都算成违例（合法的迁入新节点也计入）',
  },
  {
    id: 'C-02',
    file: 'src/consistency.mjs',
    find: '  const shouldNotMove = stayed + violated;',
    replace: '  const shouldNotMove = stayed + violated + movedToNew;',
    why: '违例率的分母混进了「本来就会动」的键',
  },
  {
    id: 'M-01',
    file: 'src/migration.mjs',
    find: 'weightedRatio: totalWeight === 0 ? 0 : movedWeight / totalWeight,',
    replace: 'weightedRatio: totalWeight === 0 ? 0 : movedWeight / total,',
    why: '加权搬迁率除以键数而不是权重总和',
  },
  {
    id: 'B-01',
    file: 'src/balance.mjs',
    find: 'gini = (2 * acc) / (n * total) - (n + 1) / n;',
    replace: 'gini = (2 * acc) / (n * total) - (n - 1) / n;',
    why: 'Gini 的偏移项符号错（不均分时会算出负值）',
  },

  // ── 容差与互证 ────────────────────────────────────────────────────
  {
    id: 'T-01',
    file: 'src/bounds.mjs',
    find: 'return { sd, margin: z * sd + 1 / Math.max(n, 1) };',
    replace: 'return { sd, margin: z * sd };',
    why: '容差丢掉 1/n 的离散修正（小样本会误判为不一致）',
  },
  {
    id: 'T-02',
    file: 'src/crosscheck.mjs',
    find: "status: ok ? 'agree' : diff > 0 ? 'above' : 'below',",
    replace: "status: ok ? 'agree' : diff > 0 ? 'below' : 'above',",
    why: '把「高于解析值」报成「低于」',
  },

  // ── 结论分级：证据层优先是最容易被改坏的一处 ──────────────────────
  {
    id: 'V-01',
    file: 'src/verdict.mjs',
    find: "const evidenceBroken = findings.some((f) => f.code === 'SP020' || f.code === 'SP021');",
    replace: "const evidenceBroken = findings.some((f) => f.code === 'SP020');",
    why: '样本不足不再算证据层问题（UNVERIFIED 退化成 HEALTHY）',
  },
  {
    id: 'V-02',
    file: 'src/verdict.mjs',
    find: "if (scheme.type === 'ring' && (scheme.params.vnodes ?? 0) < 32) {",
    replace: "if (scheme.type === 'ring' && (scheme.params.vnodes ?? 0) < 0) {",
    why: 'SP030 的阈值失效（永不触发）',
  },
  {
    id: 'V-03',
    file: 'src/verdict.mjs',
    find: 'if (ratio > opts.lowerBound * 1.5 + margin) {',
    replace: 'if (ratio > opts.lowerBound * 15 + margin) {',
    why: 'SP040 的倍数阈值放大十倍（永不触发）',
  },

  // ── 键样本与流水线 ────────────────────────────────────────────────
  {
    id: 'K-01',
    file: 'src/keys.mjs',
    find: 'acc += 1 / Math.pow(i + 1, skew);',
    replace: 'acc += 1 / Math.pow(i + 2, skew);',
    why: 'Zipf 的排名从 2 开始（最热键不再是第 1 名）',
  },
  {
    id: 'A-01',
    file: 'src/analyze.mjs',
    find: '    if (!order.appendOnly) {',
    replace: '    if (order.appendOnly) {',
    why: 'jump 的适用前提判断反了（非追加时照样硬套 1/(n+1)）',
  },
];

function runTests(cwd) {
  const r = spawnSync(process.execPath, ['--test'], { cwd, encoding: 'utf8' });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const fail = [...out.matchAll(/^# fail (\d+)$/gm)].pop();
  const pass = [...out.matchAll(/^# pass (\d+)$/gm)].pop();
  return {
    status: r.status,
    failed: fail ? Number(fail[1]) : null,
    passed: pass ? Number(pass[1]) : null,
    tail: out.trim().split('\n').slice(-3).join('\n'),
  };
}

// ── 副本 ────────────────────────────────────────────────────────────────
const tmp = mkdtempSync(path.join(os.tmpdir(), 'shardproof-mutate-'));
cpSync(ROOT, tmp, {
  recursive: true,
  filter: (src) => !SKIP.has(path.basename(src)),
});

console.log('shardproof mutate');
console.log('');
console.log(`工作副本：${tmp}`);
console.log('');

// ── 基线：必须先全绿 ────────────────────────────────────────────────────
const baseline = runTests(tmp);
if (baseline.status !== 0 || baseline.failed !== 0) {
  console.log('基线不是全绿，变异测试没有意义：');
  console.log(`  退出码 ${baseline.status}，通过 ${baseline.passed}，失败 ${baseline.failed}`);
  console.log(baseline.tail);
  console.log('');
  console.log('先让 `npm test` 全绿，再来跑变异。');
  rmSync(tmp, { recursive: true, force: true });
  process.exit(2);
}
console.log(`基线：${baseline.passed} 个用例全绿。开始注入 ${MUTANTS.length} 个变异。`);
console.log('');

// ── 逐个注入 ────────────────────────────────────────────────────────────
const problems = [];
const rows = [];

for (const m of MUTANTS) {
  const abs = path.join(tmp, m.file);
  const original = readFileSync(abs, 'utf8');
  const hits = original.split(m.find).length - 1;

  if (hits !== 1) {
    rows.push({ id: m.id, state: '注入失败', detail: `find 命中 ${hits} 次（要求恰好 1 次）` });
    problems.push(`${m.id} ${m.why}：注入失败 —— find 字符串在 ${m.file} 里命中 ${hits} 次`);
    continue;
  }

  let result;
  try {
    writeFileSync(abs, original.replace(m.find, m.replace));
    result = runTests(tmp);
  } finally {
    writeFileSync(abs, original);
  }

  const caught = result.status !== 0 || (result.failed ?? 0) > 0;
  if (caught) {
    rows.push({ id: m.id, state: '抓住', detail: `${result.failed ?? '?'} 个用例变红` });
  } else {
    rows.push({ id: m.id, state: '存活', detail: '全部用例仍然通过' });
    problems.push(`${m.id} ${m.why}：存活 —— 这个错没有任何用例能发现`);
  }
}

// ── 输出 ────────────────────────────────────────────────────────────────
for (const r of rows) {
  console.log(`  ${r.id.padEnd(6)}${r.state.padEnd(10)}${r.detail}`);
}
console.log('');

const caughtCount = rows.filter((r) => r.state === '抓住').length;
const survivedCount = rows.filter((r) => r.state === '存活').length;
const brokenCount = rows.filter((r) => r.state === '注入失败').length;
console.log(`抓住 ${caughtCount} / ${MUTANTS.length}，存活 ${survivedCount}，注入失败 ${brokenCount}`);
console.log('');

rmSync(tmp, { recursive: true, force: true });

if (problems.length === 0) {
  console.log(`没有存活的变异：这 ${MUTANTS.length} 个错，每一个都有用例在盯着。`);
  process.exit(0);
}

console.log(`发现 ${problems.length} 个问题：`);
for (let i = 0; i < problems.length; i++) console.log(`  ${i + 1}. ${problems[i]}`);
process.exit(1);
