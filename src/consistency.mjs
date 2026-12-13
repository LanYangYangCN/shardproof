// src/consistency.mjs — 一致性（单调性）检验。依赖方案层的 locateIdx，不依赖报告层。
//
// 判据（严格一致性 / strict consistency）：
//   加入新节点后，任何「旧归属节点仍在集合里」的键，其归属必须不变。
//   允许的唯一变动是「迁到新节点」——因为新节点确实接管了一部分键。
//   键从 A 迁到 B（A、B 都是旧节点）即为违例。
//
// 这是「一致性哈希」这个名字的定义性质，不是我的发明。取模方案必然违反它。

const MAX_EXAMPLES = 5;

/**
 * @param {{before:object, after:object, keys:string[], newNode:string}} opts
 */
export function checkConsistency(opts) {
  const { before, after, keys, newNode } = opts;
  if (!after.nodes.includes(newNode)) throw new Error(`新节点 ${newNode} 不在新集合中`);

  let stayed = 0;
  let movedToNew = 0;
  let violated = 0;
  const examples = [];

  for (const key of keys) {
    const from = before.nodes[before.locateIdx(key)];
    const to = after.nodes[after.locateIdx(key)];
    if (from === to) {
      stayed++;
      continue;
    }
    if (to === newNode) {
      movedToNew++;
      continue;
    }
    violated++;
    if (examples.length < MAX_EXAMPLES) examples.push({ key, from, to });
  }

  const total = keys.length;
  const shouldNotMove = stayed + violated;
  return {
    total,
    stayed,
    movedToNew,
    violated,
    violatedRatio: total === 0 ? 0 : violated / total,
    // 分母只算「本来不该动」的键，避免把合法迁入新节点算进违例率
    violatedRatioOfStable: shouldNotMove === 0 ? 0 : violated / shouldNotMove,
    examples,
    verdict: violated === 0 ? 'consistent' : 'violated',
  };
}
