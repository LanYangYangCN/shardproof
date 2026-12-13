import test from 'node:test';
import assert from 'node:assert/strict';
import { murmur3_32, hash32, hash64, ringPosition, mulberry32, bytesOf, RING_SPACE, U64_MASK } from '../src/hash.mjs';

test('murmur3 与公开向量一致', () => {
  // 向量来自 MurmurHash3 参考实现（x86_32, seed 0）
  assert.equal(murmur3_32(bytesOf(''), 0), 0x00000000);
  assert.equal(murmur3_32(bytesOf('abc'), 0), 0xb3dd93fa);
  assert.equal(murmur3_32(bytesOf('hello'), 0), 0x248bfa47);
});

test('murmur3 对长度 0..16 都不越界且落在 32 位内', () => {
  for (let len = 0; len <= 16; len++) {
    const s = 'x'.repeat(len);
    const h = murmur3_32(bytesOf(s), 12345);
    assert.ok(Number.isInteger(h), `长度 ${len} 不是整数`);
    assert.ok(h >= 0 && h <= 0xffffffff, `长度 ${len} 越界：${h}`);
  }
});

test('hash32 确定且落在 [0, 2^32)', () => {
  assert.equal(hash32('cache-a'), hash32('cache-a'));
  for (const s of ['a', 'cache-a#0', '键', 'key:12345']) {
    const h = hash32(s);
    assert.ok(h >= 0 && h < 2 ** 32);
  }
});

test('hash64 是 64 位 BigInt 且与 hash32 不同空间', () => {
  const h = hash64('cache-a');
  assert.equal(typeof h, 'bigint');
  assert.ok(h >= 0n && h < RING_SPACE);
  assert.ok(h > BigInt(0xffffffff), '高 32 位必须被用上，否则环退化成 2^32 空间');
  assert.equal(hash64('cache-a'), hash64('cache-a'));
  assert.equal(ringPosition('cache-a'), hash64('cache-a'));
});

test('hash64 的高位确实在变化（防「高位恒 0」这类静默退化）', () => {
  const highs = new Set();
  for (let i = 0; i < 200; i++) highs.add(Number(hash64(`key:${i}`) >> 60n));
  assert.ok(highs.size >= 10, `高 4 位只出现 ${highs.size} 种取值，分布明显异常`);
});

test('不同种子的 hash64 不同', () => {
  assert.notEqual(hash64('x', 0), hash64('x', 1));
});

test('mulberry32 确定且在 [0,1)', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  for (let i = 0; i < 100; i++) {
    const x = a();
    assert.equal(x, b());
    assert.ok(x >= 0 && x < 1);
  }
  assert.notEqual(mulberry32(1)(), mulberry32(2)());
});

test('U64_MASK 与 RING_SPACE 自洽', () => {
  assert.equal(RING_SPACE, 1n << 64n);
  assert.equal(U64_MASK, RING_SPACE - 1n);
  assert.equal(hash64('x') & ~U64_MASK, 0n);
});
