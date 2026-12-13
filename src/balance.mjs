// src/balance.mjs — 负载均衡度。纯计算，不依赖方案内部结构。
//
// 报四个数而不是一个：max/mean 抓「热点」，CV 抓「整体离散」，
// Gini 抓「不公平」，空节点数抓「白扩容」。只看平均值会把 3 倍热点藏起来。

/** @param {{counts:number[], weights?:number[], names:string[]}} opts */
export function balanceFromCounts(opts) {
  const { counts, names } = opts;
  const weights = opts.weights ?? new Array(counts.length).fill(1);
  const n = counts.length;
  if (n === 0) throw new Error('没有节点');
  const total = counts.reduce((a, b) => a + b, 0);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const mean = total / n;
  const weightedMean = totalWeight / n;

  const max = Math.max(...counts);
  const min = Math.min(...counts);
  const variance = counts.reduce((a, c) => a + (c - mean) ** 2, 0) / n;
  const sd = Math.sqrt(variance);

  const sorted = [...counts].sort((a, b) => a - b);
  let gini = 0;
  if (total > 0) {
    let acc = 0;
    for (let i = 0; i < n; i++) acc += (i + 1) * sorted[i];
    gini = (2 * acc) / (n * total) - (n + 1) / n;
  }

  const perNode = names.map((node, i) => ({
    node,
    keys: counts[i],
    share: total === 0 ? 0 : counts[i] / total,
    weighted: weights[i],
    weightedShare: totalWeight === 0 ? 0 : weights[i] / totalWeight,
  }));

  const weightedCounts = perNode.map((p) => p.weighted);
  const wMax = Math.max(...weightedCounts);
  const wMean = totalWeight / n;

  return {
    nodes: n,
    total,
    totalWeight,
    mean,
    max,
    min,
    maxOverMean: mean === 0 ? 0 : max / mean,
    minOverMean: mean === 0 ? 0 : min / mean,
    cv: mean === 0 ? 0 : sd / mean,
    gini,
    emptyNodes: counts.filter((c) => c === 0).length,
    weightedMaxOverMean: wMean === 0 ? 0 : wMax / wMean,
    perNode,
  };
}

/** 直接对方案 + 键算均衡度 */
export function balanceReport(opts) {
  const { scheme, keys } = opts;
  const weights = opts.weights ?? new Array(keys.length).fill(1);
  const counts = new Array(scheme.nodes.length).fill(0);
  const wsum = new Array(scheme.nodes.length).fill(0);
  for (let i = 0; i < keys.length; i++) {
    const idx = scheme.locateIdx(keys[i]);
    counts[idx]++;
    wsum[idx] += weights[i];
  }
  return balanceFromCounts({ counts, weights: wsum, names: scheme.nodes });
}
