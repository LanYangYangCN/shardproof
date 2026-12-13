// src/bounds.mjs — 容差。纯叶子模块（零内部 import）。
//
// 为什么容差不能凭感觉给「±1%」：
// 模拟值是 n 次伯努利的均值，标准差 sqrt(p(1-p)/n)。样本 5 万、p=0.25 时 sd≈0.0019，
// 拿 ±1% 当容差等于放行 5 倍标准差 —— 实现写错了也照样绿。
// 所以容差必须由「样本量 + 目标 z 值」反推，并且随样本量自动收紧。

/**
 * 二项比例的容差半宽。
 * @param {number} p 理论比例
 * @param {number} n 独立样本数
 * @param {number} z 目标 z 值（默认 4，约等于双侧 6e-5 的误判率）
 */
export function binomialTolerance(p, n, z = 4) {
  const q = Math.min(Math.max(p, 0), 1);
  const sd = Math.sqrt((q * (1 - q)) / Math.max(n, 1));
  // +1/n 是离散修正：n 很小时 sd 会趋近 0，但实测值只能取 k/n，误差下限就是 1/n
  return { sd, margin: z * sd + 1 / Math.max(n, 1) };
}

/**
 * 要让容差半宽不超过 target，需要多少样本。
 * 用于给用户一个「跑到多少键才有判别力」的明确数字，而不是含糊的「多跑点」。
 */
export function sampleSizeFor(p, target, z = 4) {
  const q = Math.min(Math.max(p, 0), 1);
  if (!(target > 0)) throw new Error('target 必须为正');
  // 先按 margin ≈ z·sd 解，再用「margin = z·sd + 1/n」迭代两次修正离散项
  let n = Math.ceil((q * (1 - q)) / Math.pow(target / z, 2));
  for (let i = 0; i < 4; i++) {
    const margin = binomialTolerance(q, n, z).margin;
    if (margin <= target) break;
    const sdNeeded = Math.max(target - 1 / n, 1e-12) / z;
    n = Math.ceil((q * (1 - q)) / (sdNeeded * sdNeeded));
  }
  return n;
}

/** 相对误差，便于人读 */
export function relError(measured, expected) {
  if (expected === 0) return measured === 0 ? 0 : Infinity;
  return (measured - expected) / expected;
}
