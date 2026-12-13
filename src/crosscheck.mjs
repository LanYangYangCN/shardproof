// src/crosscheck.mjs — 双实现互证。
//
// 解析侧：闭式公式 / 环几何 / 查找表统计（见 schemes.expectedMigration）
// 模拟侧：真实 locateIdx 逐键统计
// 两侧完全独立 —— 解析侧不看任何一次 locate 调用，模拟侧不看任何公式。
//
// 不一致时的处置是弃权（退出码 3），不是「取个平均」也不是「信模拟值」：
// 不一致意味着两者至少有一个错了，此时任何数字都不可信。

import { expectedMigration } from './schemes.mjs';
import { binomialTolerance, relError } from './bounds.mjs';

/**
 * @param {{scheme:object, next:object, newNodeIdx:number, measured:number, n:number, z?:number}} opts
 */
export function crosscheck(opts) {
  const { scheme, next, newNodeIdx, measured, n } = opts;
  const z = opts.z ?? 4;
  const expected = expectedMigration(scheme, next, newNodeIdx);
  const tol = binomialTolerance(expected.ratio, n, z);
  const diff = measured - expected.ratio;
  const ok = Math.abs(diff) <= tol.margin;
  return {
    expected,
    measured,
    diff,
    tolerance: tol,
    relError: relError(measured, expected.ratio),
    status: ok ? 'agree' : diff > 0 ? 'above' : 'below',
    ok,
  };
}
