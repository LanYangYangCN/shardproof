import test from 'node:test';
import assert from 'node:assert/strict';
import { binomialTolerance, sampleSizeFor, relError } from '../src/bounds.mjs';
import { crosscheck } from '../src/crosscheck.mjs';
import { createScheme, SCHEME_TYPES } from '../src/schemes.mjs';
import { generateKeys } from '../src/keys.mjs';
import { migrationMatrix } from '../src/migration.mjs';

test('容差随样本量单调收紧', () => {
  let prev = Infinity;
  for (const n of [1000, 10000, 100000, 1000000]) {
    const { margin } = binomialTolerance(0.25, n, 4);
    assert.ok(margin < prev, `n=${n} 的容差没有变小`);
    prev = margin;
  }
});

test('容差在 p=0.5 处最大（方差最大）', () => {
  const mid = binomialTolerance(0.5, 10000, 4).margin;
  for (const p of [0.01, 0.1, 0.25, 0.75, 0.99]) {
    assert.ok(binomialTolerance(p, 10000, 4).margin < mid, `p=${p} 的容差应小于 p=0.5`);
  }
});

test('z 值直接线性放大容差', () => {
  const a = binomialTolerance(0.3, 5000, 2).margin;
  const b = binomialTolerance(0.3, 5000, 4).margin;
  assert.ok(b > a && b < a * 2.1);
});

test('sampleSizeFor 给出的样本量真的能把容差压到目标以内', () => {
  for (const p of [0.1, 0.25, 0.5, 0.8]) {
    for (const target of [0.05, 0.02, 0.01]) {
      const n = sampleSizeFor(p, target, 4);
      const margin = binomialTolerance(p, n, 4).margin;
      assert.ok(margin <= target + 1e-12, `p=${p} target=${target} 需要 ${n} 个样本，实际容差 ${margin}`);
    }
  }
});

test('sampleSizeFor 拒绝非正目标', () => {
  assert.throws(() => sampleSizeFor(0.25, 0), /必须为正/);
});

test('相对误差在期望为 0 时不返回 NaN', () => {
  assert.equal(relError(0, 0), 0);
  assert.equal(relError(1, 0), Infinity);
  assert.ok(Math.abs(relError(0.3, 0.25) - 0.2) < 1e-12);
});

test('五种方案在 n=2..6 的扩容上都能通过互证', () => {
  // 属性测试：节点数从 2 到 6 全覆盖，避免「只在某个 n 上错」被单点用例漏掉
  const { keys } = generateKeys({ count: 20000, distribution: 'uniform', seed: 13 });
  for (const type of SCHEME_TYPES) {
    for (let n = 2; n <= 6; n++) {
      const nodes = Array.from({ length: n }, (_, i) => `node-${i}`);
      const before = createScheme({ type, nodes });
      const after = createScheme({ type, nodes: [...nodes, `node-${n}`] });
      const m = migrationMatrix({ before, after, keys });
      const c = crosscheck({ scheme: before, next: after, newNodeIdx: n, measured: m.ratio, n: keys.length });
      assert.equal(
        c.ok,
        true,
        `${type} n=${n}：实测 ${(m.ratio * 100).toFixed(3)}% vs 解析 ${(c.expected.ratio * 100).toFixed(3)}%` +
          `（容差 ±${(c.tolerance.margin * 100).toFixed(3)}）`,
      );
    }
  }
});

test('互证有牙齿：人为造出的偏差必须被判为不一致', () => {
  const before = createScheme({ type: 'rendezvous', nodes: ['a', 'b', 'c'] });
  const after = createScheme({ type: 'rendezvous', nodes: ['a', 'b', 'c', 'd'] });
  const bad = crosscheck({ scheme: before, next: after, newNodeIdx: 3, measured: 0.9, n: 50000 });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 'above');
  const low = crosscheck({ scheme: before, next: after, newNodeIdx: 3, measured: 0.05, n: 50000 });
  assert.equal(low.status, 'below');
});

test('样本量极小时容差被 1/n 兜住（不会因为 sd→0 而误判）', () => {
  const { margin } = binomialTolerance(0.25, 4, 4);
  assert.ok(margin >= 0.25, `n=4 的容差 ${margin} 应至少覆盖一个离散台阶`);
});
