import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheme } from '../src/schemes.mjs';
import { migrationMatrix } from '../src/migration.mjs';
import { generateKeys } from '../src/keys.mjs';

const NODES = ['cache-a', 'cache-b', 'cache-c'];

test('矩阵计数守恒：每行加起来等于总键数', () => {
  const { keys } = generateKeys({ count: 5000, distribution: 'uniform', seed: 5 });
  const before = createScheme({ type: 'modulo', nodes: NODES });
  const after = createScheme({ type: 'modulo', nodes: [...NODES, 'cache-d'] });
  const m = migrationMatrix({ before, after, keys });
  const sum = m.matrix.reduce((a, c) => a + c.count, 0);
  assert.equal(sum, keys.length);
  assert.equal(m.stayed + m.moved, keys.length);
});

test('原地不动的键一定在「同节点」格子里', () => {
  const { keys } = generateKeys({ count: 3000, distribution: 'uniform', seed: 5 });
  const before = createScheme({ type: 'ring', nodes: NODES });
  const after = createScheme({ type: 'ring', nodes: [...NODES, 'cache-d'] });
  const m = migrationMatrix({ before, after, keys });
  const diag = m.matrix.filter((c) => c.from === c.to).reduce((a, c) => a + c.count, 0);
  assert.equal(diag, m.stayed);
});

test('一致性方案下，非对角格子只允许出现在新节点那一列', () => {
  const { keys } = generateKeys({ count: 8000, distribution: 'uniform', seed: 11 });
  for (const type of ['ring', 'rendezvous', 'jump', 'maglev']) {
    const before = createScheme({ type, nodes: NODES });
    const after = createScheme({ type, nodes: [...NODES, 'cache-d'] });
    const m = migrationMatrix({ before, after, keys });
    const bad = m.matrix.filter((c) => c.from !== c.to && c.to !== 'cache-d');
    assert.deepEqual(bad, [], `${type} 出现了旧→旧的搬迁`);
  }
});

test('偏斜分布下加权搬迁率与去重搬迁率分离', () => {
  const g = generateKeys({ count: 40000, distribution: 'zipf', seed: 9 });
  const before = createScheme({ type: 'rendezvous', nodes: NODES });
  const after = createScheme({ type: 'rendezvous', nodes: [...NODES, 'cache-d'] });
  const m = migrationMatrix({ before, after, keys: g.keys, weights: g.weights });
  assert.equal(m.total, g.keys.length);
  assert.equal(m.totalWeight, 40000);
  assert.notEqual(m.ratio.toFixed(6), m.weightedRatio.toFixed(6), '两个口径必须能分开，否则混算会误导');

  // 从矩阵反推两个口径。加权率的分母必须是权重总和，不是键数。
  // 少了这几行，把分母写成 total（键数）也能过：两个口径照样「不相等」，
  // 只是加权率会算成一个没有意义的数 —— 变异测试抓出过这个洞。
  const movedWeight = m.matrix.filter((c) => c.from !== c.to).reduce((a, c) => a + c.weight, 0);
  const allWeight = m.matrix.reduce((a, c) => a + c.weight, 0);
  assert.equal(allWeight, m.totalWeight);
  assert.equal(movedWeight, m.movedWeight);
  assert.equal(m.weightedRatio, movedWeight / allWeight);
  assert.ok(m.weightedRatio > 0 && m.weightedRatio <= 1, `加权搬迁率 ${m.weightedRatio} 越界`);
});

test('perNode 的迁入之和等于搬迁总数，新节点迁出为 0', () => {
  const { keys } = generateKeys({ count: 4000, distribution: 'uniform', seed: 2 });
  const before = createScheme({ type: 'modulo', nodes: NODES });
  const after = createScheme({ type: 'modulo', nodes: [...NODES, 'cache-d'] });
  const m = migrationMatrix({ before, after, keys });
  const movedIn = m.perNode.reduce((a, p) => a + p.movedIn, 0);
  assert.equal(movedIn, m.moved);
  assert.equal(m.perNode.find((p) => p.node === 'cache-d').movedOut, 0);
  assert.equal(m.perNode.find((p) => p.node === 'cache-d').before, 0);
});

test('搬迁样本最多 5 条，且都真的是搬迁', () => {
  const { keys } = generateKeys({ count: 2000, distribution: 'uniform', seed: 2 });
  const before = createScheme({ type: 'modulo', nodes: NODES });
  const after = createScheme({ type: 'modulo', nodes: [...NODES, 'cache-d'] });
  const m = migrationMatrix({ before, after, keys });
  assert.ok(m.examples.length <= 5);
  for (const e of m.examples) assert.notEqual(e.from, e.to);
});
