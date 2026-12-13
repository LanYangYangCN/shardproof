// src/keys.mjs — 键样本来源。依赖 hash.mjs 的 PRNG（叶子），不依赖方案层。
//
// 为什么要 zipf：真实缓存键是偏斜的。均匀键下「搬迁比例」和「加权搬迁比例」几乎相等，
// 偏斜下二者会分开 —— 前者决定搬多少数据，后者决定命中率掉多少。

import { mulberry32 } from './hash.mjs';

export const DISTRIBUTIONS = ['uniform', 'zipf'];

/**
 * 生成键样本。
 * @param {{count:number, distribution?:string, seed?:number, distinct?:number, skew?:number}} opts
 * @returns {{keys:string[], weights:number[], distribution:string, seed:number, samples:number, distinct:number}}
 */
export function generateKeys(opts) {
  const count = opts.count;
  const distribution = opts.distribution ?? 'uniform';
  const seed = opts.seed ?? 1;
  if (!Number.isInteger(count) || count < 1) throw new Error('count 必须是正整数');
  if (!DISTRIBUTIONS.includes(distribution)) throw new Error(`未知分布：${distribution}`);

  if (distribution === 'uniform') {
    const keys = new Array(count);
    for (let i = 0; i < count; i++) keys[i] = `key:${i}`;
    return {
      keys,
      weights: new Array(count).fill(1),
      distribution,
      seed,
      samples: count,
      distinct: count,
    };
  }

  // zipf：少数热点键承担大部分请求
  const distinct = opts.distinct ?? Math.max(10, Math.round(count / 10));
  const skew = opts.skew ?? 1.1;
  if (!Number.isInteger(distinct) || distinct < 1) throw new Error('distinct 必须是正整数');
  const cdf = new Float64Array(distinct);
  let acc = 0;
  for (let i = 0; i < distinct; i++) {
    acc += 1 / Math.pow(i + 1, skew);
    cdf[i] = acc;
  }
  const rnd = mulberry32(seed);
  const counts = new Map();
  for (let s = 0; s < count; s++) {
    const u = rnd() * acc;
    let lo = 0;
    let hi = distinct - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    const key = `key:${lo}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const keys = [...counts.keys()];
  const weights = keys.map((k) => counts.get(k));
  return { keys, weights, distribution, seed, samples: count, distinct: keys.length };
}

/** 从文件读键样本：一行一个键，空行与 # 开头的行跳过；也接受 JSON 字符串数组 */
export function parseKeys(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error('JSON 键样本必须是数组');
    return arr.map((k) => String(k));
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    out.push(s.split(',')[0]);
  }
  if (out.length === 0) throw new Error('键样本为空');
  return out;
}

/** 键去重并按首次出现顺序保留，同时累加权重 */
export function dedupe(keys, weights) {
  const order = [];
  const acc = new Map();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!acc.has(k)) {
      acc.set(k, 0);
      order.push(k);
    }
    acc.set(k, acc.get(k) + (weights ? weights[i] : 1));
  }
  return { keys: order, weights: order.map((k) => acc.get(k)) };
}
