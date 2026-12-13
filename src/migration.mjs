// src/migration.mjs — 搬迁矩阵。按节点名而不是下标对齐（插入位置不同时下标空间不同）。
//
// 两个口径必须分开报：
//   ratio          去重键比例 → 决定「要搬多少数据」
//   weightedRatio  按请求频次加权 → 决定「缓存命中率掉多少」
// 均匀键下二者几乎相等；偏斜键下会明显分开，混成一个数会让人误判。

/** @param {{before:object, after:object, keys:string[], weights?:number[]}} opts */
export function migrationMatrix(opts) {
  const { before, after, keys } = opts;
  const weights = opts.weights ?? new Array(keys.length).fill(1);

  const fromNames = before.nodes;
  const toNames = after.nodes;
  const cells = new Map();
  const outByFrom = new Map();
  const inByTo = new Map();
  const beforeCount = new Map();
  const afterCount = new Map();

  let moved = 0;
  let stayed = 0;
  let totalWeight = 0;
  let movedWeight = 0;
  const examples = [];

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const w = weights[i];
    totalWeight += w;
    const from = fromNames[before.locateIdx(key)];
    const to = toNames[after.locateIdx(key)];
    beforeCount.set(from, (beforeCount.get(from) ?? 0) + 1);
    afterCount.set(to, (afterCount.get(to) ?? 0) + 1);
    const id = `${from}\u0000${to}`;
    const cell = cells.get(id) ?? { from, to, count: 0, weight: 0 };
    cell.count++;
    cell.weight += w;
    cells.set(id, cell);

    if (from === to) {
      stayed++;
    } else {
      moved++;
      movedWeight += w;
      outByFrom.set(from, (outByFrom.get(from) ?? 0) + 1);
      inByTo.set(to, (inByTo.get(to) ?? 0) + 1);
      if (examples.length < 5) examples.push({ key, from, to, weight: w });
    }
  }

  const matrix = [...cells.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );

  const perNode = toNames.map((node) => ({
    node,
    before: beforeCount.get(node) ?? 0,
    after: afterCount.get(node) ?? 0,
    movedOut: outByFrom.get(node) ?? 0,
    movedIn: inByTo.get(node) ?? 0,
  }));

  const total = keys.length;
  return {
    total,
    stayed,
    moved,
    ratio: total === 0 ? 0 : moved / total,
    weightedRatio: totalWeight === 0 ? 0 : movedWeight / totalWeight,
    totalWeight,
    movedWeight,
    matrix,
    perNode,
    examples,
  };
}
