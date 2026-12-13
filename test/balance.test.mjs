import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceFromCounts, balanceReport } from '../src/balance.mjs';
import { createScheme } from '../src/schemes.mjs';
import { generateKeys } from '../src/keys.mjs';

test('完全均分时 Gini / CV 为 0，max/mean 为 1', () => {
  const b = balanceFromCounts({ counts: [10, 10, 10, 10], names: ['a', 'b', 'c', 'd'] });
  assert.equal(b.gini, 0);
  assert.equal(b.cv, 0);
  assert.equal(b.maxOverMean, 1);
  assert.equal(b.emptyNodes, 0);
});

test('Gini 的已知值：[1,0] 是 0.5', () => {
  const b = balanceFromCounts({ counts: [1, 0], names: ['a', 'b'] });
  assert.equal(b.gini, 0.5);
  assert.equal(b.emptyNodes, 1);
  assert.equal(b.minOverMean, 0);
});

test('max/mean 与 min/mean 对应到正确的节点', () => {
  const b = balanceFromCounts({ counts: [2, 1, 1], names: ['hot', 'x', 'y'] });
  assert.equal(b.maxOverMean, 1.5);
  assert.equal(b.minOverMean, 0.75);
  assert.equal(b.perNode.find((p) => p.node === 'hot').share, 0.5);
});

test('加权失衡与去重失衡是两件事', () => {
  // 键数一样多，但热点节点的请求量是别人的 9 倍
  const b = balanceFromCounts({ counts: [100, 100], weights: [900, 100], names: ['hot', 'cold'] });
  assert.equal(b.maxOverMean, 1);
  assert.equal(b.weightedMaxOverMean, 1.8);
  assert.equal(b.perNode[0].weightedShare, 0.9);
});

test('空节点被单独计数（白扩容的信号）', () => {
  const b = balanceFromCounts({ counts: [50, 0, 50, 0], names: ['a', 'b', 'c', 'd'] });
  assert.equal(b.emptyNodes, 2);
  assert.equal(b.total, 100);
});

test('没有节点时报错，而不是返回 NaN', () => {
  assert.throws(() => balanceFromCounts({ counts: [], names: [] }), /没有节点/);
});

test('环方案的虚拟节点数越多，失衡越小', () => {
  const { keys } = generateKeys({ count: 30000, distribution: 'uniform', seed: 4 });
  const nodes = ['a', 'b', 'c', 'd'];
  // 单一种子的点位分布本身有随机性，所以取 4 个种子的均值再比 —— 比的是趋势，不是某一次的运气
  const avg = (vnodes) => {
    let sum = 0;
    for (const seed of [0, 1, 2, 3]) {
      sum += balanceReport({ scheme: createScheme({ type: 'ring', nodes, vnodes, seed }), keys }).maxOverMean;
    }
    return sum / 4;
  };
  const [v2, v32, v160, v1000] = [avg(2), avg(32), avg(160), avg(1000)];
  assert.ok(v2 > v32, `vnodes=2 (${v2.toFixed(3)}) 应比 vnodes=32 (${v32.toFixed(3)}) 更失衡`);
  assert.ok(v32 > v160, `vnodes=32 (${v32.toFixed(3)}) 应比 vnodes=160 (${v160.toFixed(3)}) 更失衡`);
  assert.ok(v160 > v1000, `vnodes=160 (${v160.toFixed(3)}) 应比 vnodes=1000 (${v1000.toFixed(3)}) 更失衡`);
  assert.ok(v1000 < 1.06, `vnodes=1000 仍失衡：${v1000.toFixed(3)}`);
});

test('rendezvous 与 jump 天然均匀（无需虚拟节点）', () => {
  const { keys } = generateKeys({ count: 30000, distribution: 'uniform', seed: 4 });
  for (const type of ['rendezvous', 'jump']) {
    const b = balanceReport({ scheme: createScheme({ type, nodes: ['a', 'b', 'c', 'd'] }), keys });
    assert.ok(b.maxOverMean < 1.05, `${type} max/mean ${b.maxOverMean}`);
  }
});
