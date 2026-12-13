// src/analyze.mjs — 分析流水线：把方案、键、检验、互证、结论串成一次运行。
//
// 顺序不可换：互证必须在结论之前（否则会拿不可信的数字下结论），
// 负载均衡必须用扩容后的方案（用扩容前算等于没回答「扩完会不会热点」）。

import { createScheme } from './schemes.mjs';
import { checkConsistency } from './consistency.mjs';
import { migrationMatrix } from './migration.mjs';
import { balanceReport } from './balance.mjs';
import { crosscheck } from './crosscheck.mjs';
import { evaluate, checkAppendOnly } from './verdict.mjs';

/**
 * @param {object} opts
 * @param {string} opts.type 方案类型
 * @param {string[]} opts.nodes 扩容前节点
 * @param {string} opts.newNode 新节点名
 * @param {number} [opts.at] 插入位置，默认末尾
 * @param {string[]} opts.keys 键
 * @param {number[]} [opts.weights]
 * @param {object} [opts.sample] 样本元信息
 */
export function runAnalysis(opts) {
  const { type, nodes, newNode, keys } = opts;
  const weights = opts.weights ?? new Array(keys.length).fill(1);
  const at = opts.at ?? nodes.length;
  if (!Number.isInteger(at) || at < 0 || at > nodes.length) {
    throw new Error(`插入位置越界：${at}（节点数 ${nodes.length}）`);
  }
  if (nodes.includes(newNode)) throw new Error(`节点 ${newNode} 已存在`);

  const after = [...nodes];
  after.splice(at, 0, newNode);

  const params = { vnodes: opts.vnodes, tableSize: opts.tableSize, seed: opts.seed };
  const before = createScheme({ type, nodes, ...params });
  const next = createScheme({ type, nodes: after, ...params });

  const consistency = checkConsistency({ before, after: next, keys, newNode });
  const migration = migrationMatrix({ before, after: next, keys, weights });
  const balance = balanceReport({ scheme: next, keys, weights });

  // 解析模型有适用前提。前提不成立时不能报「互证不一致」——
  // 那会把「模型不适用」误报成「实现错了」，而两者修法完全相反。
  let crossSkipReason = null;
  if (type === 'jump') {
    const order = checkAppendOnly(nodes, after);
    if (!order.appendOnly) {
      crossSkipReason = 'jump 的桶号即节点下标，非尾部追加时 1/(n+1) 解析模型不适用';
    }
  }
  const cross = crossSkipReason
    ? null
    : crosscheck({
        scheme: before,
        next,
        newNodeIdx: at,
        measured: migration.ratio,
        n: keys.length,
        z: opts.z,
      });

  const lowerBound = 1 / after.length;
  const result = evaluate({
    scheme: before,
    next,
    consistency,
    migration,
    crosscheck: cross,
    balance,
    opts: {
      minSample: opts.minSample,
      maxImbalance: opts.maxImbalance,
      lowerBound,
    },
  });

  return {
    scheme: before,
    next,
    newNode,
    newNodeIdx: at,
    sample: opts.sample ?? {
      distribution: 'custom',
      seed: 0,
      distinct: new Set(keys).size,
      samples: keys.length,
    },
    consistency,
    migration,
    balance,
    cross,
    crossSkipReason,
    lowerBound,
    z: opts.z ?? 4,
    ...result,
  };
}
