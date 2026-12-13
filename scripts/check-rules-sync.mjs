#!/usr/bin/env node
// scripts/check-rules-sync.mjs — 文档与实现的对账。
//
// 为什么需要它：README 里的「9 条规则 / 5 种方案 / 38 个导出 / 7 个子命令 / 91 个用例」
// 全是手写的数字。手写的数字迟早会与代码不一致，而不一致的那一天不会有人收到通知。
//
// 一个原则：**只输出一个问题列表**。分成「错误」和「警告」两个列表时，
// 人会只看第一个列表，第二个列表里的问题就永远没人修。
//
// 检查方向是双向的：
//   代码有、文档没写   → 文档落后
//   文档有、代码没有   → 文档骗人（更糟）
//   登记了但从不发射   → 规则表里的这一行是装饰品

import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { RULES, RULE_BY_CODE } from '../src/verdict.mjs';
import { SCHEME_TYPES } from '../src/schemes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const problems = [];
const add = (where, message) => problems.push(`${where}：${message}`);

const README = read('README.md');
const VERDICT_SRC = read('src/verdict.mjs');
const CLI_SRC = read('src/cli.mjs');
const INDEX_SRC = read('src/index.mjs');

const SEVERITIES = new Set(['error', 'warn', 'info']);

// ── 1. 规则表自身的自洽 ────────────────────────────────────────────────
const seen = new Set();
for (const r of RULES) {
  if (seen.has(r.code)) add('src/verdict.mjs', `规则码 ${r.code} 重复登记`);
  seen.add(r.code);
  if (!SEVERITIES.has(r.severity)) add('src/verdict.mjs', `${r.code} 的 severity「${r.severity}」不合法`);
  if (!r.title || !r.title.trim()) add('src/verdict.mjs', `${r.code} 缺 title`);
  if (!r.why || !r.why.trim()) add('src/verdict.mjs', `${r.code} 缺 why（规则表里最有用的一列）`);
}

// ── 2. README 的规则表 ────────────────────────────────────────────────
// 只认 `| SPxxx | severity | title | condition |` 这种四列行，避免把正文里的提及当成表项。
const docRows = new Map();
for (const line of README.split('\n')) {
  const m = /^\|\s*(SP\d{3})\s*\|\s*(\w+)\s*\|\s*([^|]+?)\s*\|/.exec(line);
  if (m) docRows.set(m[1], { severity: m[2], title: m[3].trim() });
}

for (const r of RULES) {
  const row = docRows.get(r.code);
  if (!row) {
    add('README.md', `规则表缺 ${r.code}（代码里有，文档没写）`);
    continue;
  }
  if (row.severity !== r.severity) {
    add('README.md', `${r.code} 的级别不一致：文档 ${row.severity}，代码 ${r.severity}`);
  }
  if (row.title !== r.title) {
    add('README.md', `${r.code} 的标题不一致：\n      文档「${row.title}」\n      代码「${r.title}」`);
  }
}
for (const code of docRows.keys()) {
  if (!RULE_BY_CODE.has(code)) add('README.md', `规则表里的 ${code} 在代码里不存在（文档骗人）`);
}

// ── 3. 登记的规则必须真的会被发射 ──────────────────────────────────────
// 解析代码侧事实要抓整条语句：这里只认 `finding('SPxxx'` 这种调用形态，
// 不认注释或字符串里的提及 —— 否则一个被注释掉的发射点也算「有」。
const emitted = new Set();
for (const file of readdirSync(path.join(ROOT, 'src'))) {
  if (!file.endsWith('.mjs')) continue;
  const src = read(path.join('src', file));
  for (const m of src.matchAll(/\bfinding\(\s*'(SP\d{3})'/g)) emitted.add(m[1]);
}

for (const r of RULES) {
  if (!emitted.has(r.code)) {
    add('src/', `${r.code} 登记在规则表里，但没有任何 finding() 发射它 —— 这一行是装饰品`);
  }
}
for (const code of emitted) {
  if (!RULE_BY_CODE.has(code)) {
    add('src/', `发射了未登记的规则码 ${code}（只有运行到那一行才会抛错）`);
  }
}

// ── 4. 结论映射块必须覆盖所有「能改变判定」的规则 ──────────────────────
// 判据：从 verdict.mjs 的 `const evidenceBroken` 到 `let exitCode` 之间出现的规则码，
// 就是会改变结论的码。它们在 README §五 的映射块里必须都出现。
const decisionSlice = VERDICT_SRC.slice(
  VERDICT_SRC.indexOf('const evidenceBroken'),
  VERDICT_SRC.indexOf('let exitCode'),
);
const verdictDriving = new Set([...decisionSlice.matchAll(/SP\d{3}/g)].map((m) => m[0]));

const mapBlock = README.split(/^```text$/m)
  .slice(1)
  .map((chunk) => chunk.split(/^```$/m)[0])
  .find((body) => body.trimStart().startsWith('证据层'));

if (!mapBlock) {
  add('README.md', '找不到 §五 的结论映射块（首行应为「证据层」）');
} else {
  for (const code of verdictDriving) {
    if (!mapBlock.includes(code)) {
      add('README.md', `结论映射块漏了 ${code} —— 它能改变判定，但文档没说会改成什么`);
    }
  }
  for (const m of mapBlock.matchAll(/SP\d{3}/g)) {
    if (!RULE_BY_CODE.has(m[0])) add('README.md', `结论映射块里出现了未登记的 ${m[0]}`);
  }
}

// ── 5. 手写的统计数字 ──────────────────────────────────────────────────
const stats = /共 \*\*(\d+)\*\* 条规则，支持 \*\*(\d+)\*\* 种方案，公开导出 \*\*(\d+)\*\* 个，CLI \*\*(\d+)\*\* 个子命令，测试 \*\*(\d+)\*\* 个用例/.exec(
  README,
);
const exportNames = [...INDEX_SRC.matchAll(/^export \{([^}]+)\}/gm)]
  .flatMap((m) => m[1].split(','))
  .map((s) => s.trim())
  .filter(Boolean);

const usageBlock = CLI_SRC.slice(CLI_SRC.indexOf('const USAGE'), CLI_SRC.indexOf('\n选项'));
const commands = [...usageBlock.matchAll(/^ {2}([a-z]+) {2,}/gm)].map((m) => m[1]);

const testFiles = readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs'));

// 用例数不能用正则数 `test(`：docs.test.mjs 里的示例是 for 循环生成的，
// 静态数一遍只能数到循环本身，数不到它跑出来的 4 个用例（87 vs 91）。
// 唯一可信的来源是测试运行器自己报的 `# tests N`。
const runner = spawnSync(process.execPath, ['--test'], { cwd: ROOT, encoding: 'utf8' });
const runnerOut = `${runner.stdout ?? ''}\n${runner.stderr ?? ''}`;
const totalMatch = [...runnerOut.matchAll(/^# tests (\d+)$/gm)].pop();
const testCount = totalMatch ? Number(totalMatch[1]) : null;
if (testCount === null) {
  add('test/', `无法从测试运行器读到用例总数（退出码 ${runner.status}）`);
}

const actual = {
  rules: RULES.length,
  schemes: SCHEME_TYPES.length,
  exports: exportNames.length,
  commands: commands.length,
  tests: testCount,
};

if (!stats) {
  add('README.md', '找不到统计行（格式应为「共 **N** 条规则，支持 **N** 种方案，…」）');
} else {
  const claimed = {
    rules: Number(stats[1]),
    schemes: Number(stats[2]),
    exports: Number(stats[3]),
    commands: Number(stats[4]),
    tests: Number(stats[5]),
  };
  const label = { rules: '规则', schemes: '方案', exports: '导出', commands: '子命令', tests: '用例' };
  for (const key of Object.keys(claimed)) {
    if (claimed[key] !== actual[key]) {
      add('README.md', `统计行说 ${claimed[key]} 个${label[key]}，实测 ${actual[key]} 个`);
    }
  }
}

// README §二 和 §十二 里还有两处重复的用例数，一起查 —— 只查一处等于没查。
for (const m of README.matchAll(/npm test\s+# (\d+) 个用例/g)) {
  if (Number(m[1]) !== actual.tests) add('README.md', `§二 的「npm test # ${m[1]} 个用例」与实测 ${actual.tests} 不符`);
}
for (const m of README.matchAll(/(\d+) 个文件 (\d+) 个用例/g)) {
  if (Number(m[1]) !== testFiles.length) add('README.md', `目录结构里说 ${m[1]} 个测试文件，实测 ${testFiles.length} 个`);
  if (Number(m[2]) !== actual.tests) add('README.md', `目录结构里说 ${m[2]} 个用例，实测 ${actual.tests} 个`);
}

// ── 输出：先报「查了什么」，再报「有什么问题」─────────────────────────
console.log('shardproof rules-sync');
console.log('');
console.log(`规则 ${actual.rules} 条，文档表 ${docRows.size} 行，代码发射点 ${emitted.size} 个`);
console.log(`方案 ${actual.schemes} 种，公开导出 ${actual.exports} 个，子命令 ${actual.commands} 个`);
console.log(`测试文件 ${testFiles.length} 个，用例 ${actual.tests} 个`);
console.log(`结论映射块覆盖 ${verdictDriving.size} 个判定型规则码`);
console.log('');

if (problems.length === 0) {
  console.log('一致：文档与实现没有发现偏差。');
  process.exit(0);
}

console.log(`发现 ${problems.length} 个问题：`);
for (let i = 0; i < problems.length; i++) {
  console.log(`  ${i + 1}. ${problems[i]}`);
}
process.exit(1);
