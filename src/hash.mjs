// src/hash.mjs — 纯叶子模块（零内部 import）
//
// 为什么不用 Math.random / Date：映射必须跨进程、跨机器逐字节可复现。
// 为什么不用第三方哈希：零运行时依赖是硬约束。
//
// 两个空间：
//   hash32 → [0, 2^32)  用于 Maglev 的 offset/skip、以及模运算方案
//   hash64 → [0, 2^64)  BigInt，用于哈希环位置（2^32 空间在 10 万点时碰撞率不可忽略）

const enc = new TextEncoder();

export const RING_SPACE = 1n << 64n;
export const U64_MASK = RING_SPACE - 1n;

/** 字符串 → UTF-8 字节（稳定，不受区域设置影响） */
export function bytesOf(str) {
  return enc.encode(String(str));
}

/**
 * MurmurHash3 x86_32。
 * 选它而不是 FNV-1a：FNV 对相似前缀的字符串（`node-a` / `node-b`）低位相关性明显，
 * 会让「同一节点的多个虚拟节点」在环上聚成簇，人为制造负载不均。
 */
export function murmur3_32(bytes, seed = 0) {
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  const len = bytes.length;
  const nblocks = len >>> 2;
  let h = seed >>> 0;

  for (let i = 0; i < nblocks; i++) {
    const o = i << 2;
    let k = (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
    k = Math.imul(k, c1) >>> 0;
    k = ((k << 15) | (k >>> 17)) >>> 0;
    k = Math.imul(k, c2) >>> 0;
    h = (h ^ k) >>> 0;
    h = ((h << 13) | (h >>> 19)) >>> 0;
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
  }

  const tail = nblocks << 2;
  const rem = len & 3;
  let k1 = 0;
  if (rem === 3) k1 ^= bytes[tail + 2] << 16;
  if (rem >= 2) k1 ^= bytes[tail + 1] << 8;
  if (rem >= 1) {
    k1 ^= bytes[tail];
    k1 = Math.imul(k1, c1) >>> 0;
    k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
    k1 = Math.imul(k1, c2) >>> 0;
    h = (h ^ k1) >>> 0;
  }

  h = (h ^ len) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h >>> 0;
}

/** 32 位哈希，[0, 2^32) 的安全整数 */
export function hash32(str, seed = 0) {
  return murmur3_32(bytesOf(str), seed >>> 0);
}

/**
 * 64 位哈希。两轮不同种子的 murmur 拼接。
 * 不用「两个 32 位相加」：那会让高低位共享同一个雪崩路径，环上出现周期性间距。
 */
export function hash64(str, seed = 0) {
  const bytes = bytesOf(str);
  const hi = murmur3_32(bytes, seed >>> 0) >>> 0;
  const lo = murmur3_32(bytes, (seed ^ 0x9e3779b9) >>> 0) >>> 0;
  return ((BigInt(hi) << 32n) | BigInt(lo)) & U64_MASK;
}

/** 环坐标，等价于 hash64，单独取名是为了让调用点自解释 */
export function ringPosition(str, seed = 0) {
  return hash64(str, seed);
}

/** mulberry32：确定性 PRNG，用于生成键样本 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
