// src/index.mjs — 公开导出。

export { hash32, hash64, ringPosition, murmur3_32, mulberry32, RING_SPACE, U64_MASK, bytesOf } from './hash.mjs';
export { createScheme, locateMany, expectedMigration, SCHEME_TYPES, SCHEME_INFO } from './schemes.mjs';
export { generateKeys, parseKeys, dedupe, DISTRIBUTIONS } from './keys.mjs';
export { checkConsistency } from './consistency.mjs';
export { migrationMatrix } from './migration.mjs';
export { balanceFromCounts, balanceReport } from './balance.mjs';
export { binomialTolerance, sampleSizeFor, relError } from './bounds.mjs';
export { crosscheck } from './crosscheck.mjs';
export { RULES, RULE_BY_CODE, VERDICTS, checkAppendOnly, evaluate } from './verdict.mjs';
export { runAnalysis } from './analyze.mjs';
export { renderAnalyze, renderCompare, renderMigration, renderBalance, renderRules, num } from './report.mjs';
export { main } from './cli.mjs';
