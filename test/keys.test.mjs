import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeys, parseKeys, dedupe, DISTRIBUTIONS } from '../src/keys.mjs';

test('均匀样本：键唯一、权重全 1', () => {
  const g = generateKeys({ count: 500, distribution: 'uniform', seed: 1 });
  assert.equal(g.keys.length, 500);
  assert.equal(new Set(g.keys).size, 500);
  assert.ok(g.weights.every((w) => w === 1));
  assert.equal(g.distinct, 500);
});

test('均匀样本可复现', () => {
  const a = generateKeys({ count: 100, distribution: 'uniform', seed: 7 });
  const b = generateKeys({ count: 100, distribution: 'uniform', seed: 7 });
  assert.deepEqual(a.keys, b.keys);
});

test('zipf 样本：去重后权重之和等于请求数', () => {
  const g = generateKeys({ count: 10000, distribution: 'zipf', seed: 2 });
  const sum = g.weights.reduce((a, b) => a + b, 0);
  assert.equal(sum, 10000);
  assert.equal(g.samples, 10000);
  assert.ok(g.distinct < 10000, 'zipf 必须产生重复键，否则不是偏斜分布');
  assert.equal(g.keys.length, g.weights.length);
});

test('zipf 的头号热点键占比显著高于均匀', () => {
  const z = generateKeys({ count: 20000, distribution: 'zipf', seed: 4 });
  const topShare = Math.max(...z.weights) / 20000;
  assert.ok(topShare > 0.05, `最热键只占 ${(topShare * 100).toFixed(1)}%，偏斜度不足`);
});

test('zipf 的指数是精确的：p0/p1 必须等于 2^skew', () => {
  // p(k) ∝ 1/(k+1)^skew，所以 p0/p1 = 2^skew，与样本量无关。
  // 只断言「头号热点占比高」是不够的：把排名从 i+1 改成 i+2（整体后移一位），
  // 排序一点没变，热点还是那个热点，只有指数变了 —— 那种错必须有这一条才抓得住。
  const skew = 1.1;
  const g = generateKeys({ count: 200000, distribution: 'zipf', seed: 11, skew });
  const byKey = new Map(g.keys.map((k, i) => [k, g.weights[i]]));
  const ratio = byKey.get('key:0') / byKey.get('key:1');
  const want = Math.pow(2, skew);
  assert.ok(
    Math.abs(ratio - want) / want < 0.05,
    `p0/p1 = ${ratio.toFixed(3)}，应接近 2^${skew} = ${want.toFixed(3)}`,
  );
});

test('zipf 的 distinct 可显式指定', () => {
  const g = generateKeys({ count: 5000, distribution: 'zipf', distinct: 50, seed: 1 });
  assert.ok(g.distinct <= 50);
});

test('非法参数报错而不是静默返回空', () => {
  assert.throws(() => generateKeys({ count: 0 }), /正整数/);
  assert.throws(() => generateKeys({ count: 10, distribution: 'nope' }), /未知分布/);
  assert.throws(() => generateKeys({ count: 10, distribution: 'zipf', distinct: 0 }), /正整数/);
});

test('parseKeys 支持纯文本与 JSON 数组', () => {
  assert.deepEqual(parseKeys('a\nb\n\n# 注释\nc\n'), ['a', 'b', 'c']);
  assert.deepEqual(parseKeys('["x","y"]'), ['x', 'y']);
  assert.deepEqual(parseKeys('a,1\nb,2\n'), ['a', 'b'], 'CSV 只取第一列');
  assert.throws(() => parseKeys('\n\n'), /为空/);
});

test('dedupe 保留首次出现顺序并累加权重', () => {
  const r = dedupe(['a', 'b', 'a', 'c', 'b', 'a']);
  assert.deepEqual(r.keys, ['a', 'b', 'c']);
  assert.deepEqual(r.weights, [3, 2, 1]);
});

test('DISTRIBUTIONS 与 generateKeys 支持的一致', () => {
  assert.deepEqual(DISTRIBUTIONS, ['uniform', 'zipf']);
  for (const d of DISTRIBUTIONS) {
    assert.ok(generateKeys({ count: 20, distribution: d }).keys.length > 0, `${d} 生成为空`);
  }
});
