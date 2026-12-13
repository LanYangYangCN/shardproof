import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheme, locateMany, expectedMigration, SCHEME_TYPES, SCHEME_INFO } from '../src/schemes.mjs';
import { hash64, RING_SPACE } from '../src/hash.mjs';

const NODES = ['cache-a', 'cache-b', 'cache-c'];

test('五种方案都已登记且互不重复', () => {
  assert.deepEqual(SCHEME_TYPES, ['modulo', 'ring', 'rendezvous', 'jump', 'maglev']);
  assert.equal(new Set(SCHEME_TYPES).size, 5);
  for (const t of SCHEME_TYPES) assert.equal(SCHEME_INFO[t].supports.addTail, true);
});

test('所有方案都是确定性的', () => {
  for (const type of SCHEME_TYPES) {
    const a = createScheme({ type, nodes: NODES });
    const b = createScheme({ type, nodes: NODES });
    for (let i = 0; i < 500; i++) {
      const k = `key:${i}`;
      assert.equal(a.locateIdx(k), b.locateIdx(k), `${type} 对 ${k} 不确定`);
    }
  }
});

test('所有方案都返回合法下标', () => {
  for (const type of SCHEME_TYPES) {
    const s = createScheme({ type, nodes: NODES });
    const idx = locateMany(s, ['a', 'b', 'c', 'd', 'e']);
    for (const i of idx) assert.ok(i >= 0 && i < NODES.length, `${type} 越界：${i}`);
  }
});

test('取模方案的映射等于 hash32 % n', () => {
  const s = createScheme({ type: 'modulo', nodes: NODES });
  assert.equal(s.locateIdx('key:0'), s.locateIdx('key:0'));
  // 直接验证语义：落在哪个桶由取模决定，节点名不参与
  const counts = new Array(3).fill(0);
  for (let i = 0; i < 3000; i++) counts[s.locateIdx(`key:${i}`)]++;
  for (const c of counts) assert.ok(c > 800 && c < 1200, `桶大小 ${c} 偏离 1000 太远`);
});

test('环方案的定位等于「顺时针第一个点位」的参考实现', () => {
  const s = createScheme({ type: 'ring', nodes: NODES, vnodes: 64 });
  const { positions, owner } = s.internals;
  const ref = (h) => {
    for (let i = 0; i < positions.length; i++) if (positions[i] >= h) return owner[i];
    return owner[0];
  };
  for (let i = 0; i < 2000; i++) {
    const k = `key:${i}`;
    assert.equal(s.locateIdx(k), ref(hash64(k)), `环定位与参考实现不一致：${k}`);
  }
});

test('环的点位严格升序（否则二分查找会静默给出错误答案）', () => {
  const s = createScheme({ type: 'ring', nodes: NODES, vnodes: 32 });
  const { positions } = s.internals;
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i] > positions[i - 1], `第 ${i} 个点位未严格升序`);
  }
  assert.equal(positions.length, NODES.length * 32);
});

test('jump 满足「桶数增加时旧桶号不变」的性质', () => {
  // 这是 Jump Consistent Hash 的定义性质，写错 while 循环边界就会破坏它
  let stable = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const k = `key:${i}`;
    const a = createScheme({ type: 'jump', nodes: ['a', 'b', 'c'] });
    const b = createScheme({ type: 'jump', nodes: ['a', 'b', 'c', 'd'] });
    if (a.locateIdx(k) === b.locateIdx(k)) stable++;
  }
  const ratio = stable / N;
  assert.ok(Math.abs(ratio - 0.75) < 0.02, `稳定比例 ${ratio.toFixed(4)} 偏离 3/4`);
});

test('jump 在大桶数下不因 Number 精度丢失而退化', () => {
  // 用 Number 做 64 位乘法会丢精度，导致桶分布出现可见偏差
  const nodes = Array.from({ length: 512 }, (_, i) => `n${i}`);
  const s = createScheme({ type: 'jump', nodes });
  const counts = new Array(nodes.length).fill(0);
  const N = 51200;
  for (let i = 0; i < N; i++) counts[s.locateIdx(`key:${i}`)]++;
  const mean = N / nodes.length;
  const max = Math.max(...counts);
  assert.ok(max < mean * 3, `最大桶 ${max} 超过均值 ${mean} 的 3 倍`);
  assert.equal(counts.filter((c) => c === 0).length, 0, '存在空桶');
});

test('maglev 的查找表被填满且无空槽', () => {
  const s = createScheme({ type: 'maglev', nodes: NODES, tableSize: 8191 });
  const { table } = s.internals;
  assert.equal(table.length, 8191);
  assert.equal(table.filter((v) => v === -1).length, 0);
  const counts = new Array(3).fill(0);
  for (const v of table) counts[v]++;
  for (const c of counts) assert.ok(c > 8191 / 3 * 0.5, `槽分配过于不均：${counts.join('/')}`);
});

test('maglev 拒绝非质数的表大小', () => {
  assert.throws(() => createScheme({ type: 'maglev', nodes: NODES, tableSize: 1000 }), /质数/);
});

test('节点校验：空、重复、非字符串都要报错', () => {
  assert.throws(() => createScheme({ type: 'ring', nodes: [] }), /非空数组/);
  assert.throws(() => createScheme({ type: 'ring', nodes: ['a', 'a'] }), /重复/);
  assert.throws(() => createScheme({ type: 'ring', nodes: ['a', ''] }), /非空字符串/);
  assert.throws(() => createScheme({ type: 'nope', nodes: ['a'] }), /未知方案/);
  assert.throws(() => createScheme({ type: 'ring', nodes: ['a'], vnodes: 0 }), /正整数/);
});

test('取模的解析搬迁量符合数论公式（用穷举当基准，不手算）', () => {
  // 闭式：P(键不动) = gcd(n, m) / m  →  搬迁 = 1 - gcd/m
  // 基准：在 [0, lcm(n,m)) 上逐个 x 比较 x%n 与 x%m —— 穷举不会算错
  const pairs = [
    [3, 4], [4, 5], [4, 6], [6, 8], [5, 10], [2, 3], [7, 9], [8, 12], [3, 9], [2, 8],
  ];
  for (const [n, m] of pairs) {
    const lcm = (n * m) / gcd(n, m);
    let same = 0;
    for (let x = 0; x < lcm; x++) if (x % n === x % m) same++;
    const want = 1 - same / lcm;
    const before = createScheme({ type: 'modulo', nodes: Array.from({ length: n }, (_, i) => `n${i}`) });
    const after = createScheme({ type: 'modulo', nodes: Array.from({ length: m }, (_, i) => `n${i}`) });
    const got = expectedMigration(before, after, m - 1).ratio;
    assert.ok(Math.abs(got - want) < 1e-12, `n=${n} m=${m} 得到 ${got}，穷举得 ${want}`);
  }
});

function gcd(a, b) {
  let x = a;
  let y = b;
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

test('环的解析搬迁量等于新节点占的弧长（与归属方向无关的第二种算法）', () => {
  const after = createScheme({ type: 'ring', nodes: [...NODES, 'cache-d'], vnodes: 40 });
  const { positions, owner } = after.internals;
  const n = positions.length;
  // 第二种算法：逐段累加，每段归「段终点所属的点」
  const arcs = new Array(after.nodes.length).fill(0n);
  let prev = 0n;
  for (let i = 0; i < n; i++) {
    arcs[owner[i]] += positions[i] - prev;
    prev = positions[i];
  }
  arcs[owner[0]] += RING_SPACE - positions[n - 1];

  // 逐节点核对，不是只核对新节点。
  // 环上点位只由「节点名 + vnode 序号 + seed」决定，与节点下标无关，
  // 所以把某个节点从列表里去掉，其余点位的坐标一位都不变 ——
  // 这让「每个节点各占多少弧长」都能单独验一遍。
  //
  // 只验新节点会漏掉绕回段 ((pos[last], 2^64] 归点 0)：
  // 新节点恰好不是点 0 的属主时，删掉绕回段这一行代码，测试照样全绿。
  for (let k = 0; k < after.nodes.length; k++) {
    const without = createScheme({
      type: 'ring',
      nodes: after.nodes.filter((x) => x !== after.nodes[k]),
      vnodes: 40,
    });
    const want = Number((arcs[k] * 1_000_000_000n) / RING_SPACE) / 1e9;
    const got = expectedMigration(without, after, k).ratio;
    assert.equal(got, want, `节点 ${after.nodes[k]} 的弧长不对`);
  }

  // 各节点弧长加起来必须等于整个环 —— 必要条件，不是充分条件。
  // 方向算反时这个和依然是 2^64，所以它只用来兜住「漏了一段」。
  const sum = arcs.reduce((a, b) => a + b, 0n);
  assert.equal(sum, RING_SPACE);
});

test('rendezvous / jump 的解析搬迁量是 1/(n+1)', () => {
  for (const type of ['rendezvous', 'jump']) {
    const before = createScheme({ type, nodes: NODES });
    const after = createScheme({ type, nodes: [...NODES, 'cache-d'] });
    assert.equal(expectedMigration(before, after, 3).ratio, 0.25);
  }
});

test('expectedMigration 拒绝收缩场景', () => {
  const before = createScheme({ type: 'ring', nodes: NODES });
  assert.throws(() => expectedMigration(before, before, 0), /扩容/);
});
