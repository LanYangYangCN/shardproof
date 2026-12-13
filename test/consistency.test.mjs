import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheme, SCHEME_TYPES } from '../src/schemes.mjs';
import { checkConsistency } from '../src/consistency.mjs';
import { generateKeys } from '../src/keys.mjs';

const NODES = ['cache-a', 'cache-b', 'cache-c'];
const NEW = 'cache-d';
const { keys } = generateKeys({ count: 20000, distribution: 'uniform', seed: 3 });

function run(type, nodes = NODES, next = [...NODES, NEW]) {
  const before = createScheme({ type, nodes });
  const after = createScheme({ type, nodes: next });
  return checkConsistency({ before, after, keys, newNode: NEW });
}

test('取模方案必然违反一致性', () => {
  const r = run('modulo');
  assert.equal(r.verdict, 'violated');
  assert.ok(r.violated > 0, '取模居然没违例，判据写反了');
  // 理论上约 3/4 的键会动，其中约 1/4 落到新节点，剩下约 1/2 是「旧→旧」
  assert.ok(r.violatedRatio > 0.4 && r.violatedRatio < 0.6, `违例率 ${r.violatedRatio} 不在 0.4–0.6`);
});

test('四种一致性方案零违例', () => {
  for (const type of SCHEME_TYPES.filter((t) => t !== 'modulo')) {
    const r = run(type);
    assert.equal(r.verdict, 'consistent', `${type} 出现 ${r.violated} 个违例`);
    assert.equal(r.violated, 0);
    assert.equal(r.stayed + r.movedToNew, r.total, `${type} 计数不守恒`);
  }
});

test('违例时给出可复现的反例', () => {
  const r = run('modulo');
  assert.ok(r.examples.length > 0, '违例却没有反例');
  for (const ex of r.examples) {
    assert.notEqual(ex.from, ex.to);
    assert.notEqual(ex.to, NEW, '反例里出现了「迁到新节点」这种合法情形');
    assert.ok(NODES.includes(ex.from), '反例的 from 不在旧节点集合里');
    assert.ok(NODES.includes(ex.to), '反例的 to 不是旧节点，那就不是违例');
  }
});

test('一致时不给反例（避免把合法搬迁误报成违例）', () => {
  for (const type of ['ring', 'rendezvous', 'jump', 'maglev']) {
    assert.deepEqual(run(type).examples, [], `${type} 明明一致却给了反例`);
  }
});

test('新节点不在集合中时报错', () => {
  const before = createScheme({ type: 'ring', nodes: NODES });
  const after = createScheme({ type: 'ring', nodes: NODES });
  assert.throws(() => checkConsistency({ before, after, keys: keys.slice(0, 10), newNode: 'nope' }), /不在新集合/);
});

test('违例率的两个分母口径都要给（且只在有违例时不同）', () => {
  const r = run('modulo');
  assert.notEqual(r.violatedRatio, r.violatedRatioOfStable);
  assert.ok(r.violatedRatioOfStable > r.violatedRatio, '剔除合法迁入后，违例率应更高');
  const ok = run('ring');
  assert.equal(ok.violatedRatio, 0);
  assert.equal(ok.violatedRatioOfStable, 0);
});
