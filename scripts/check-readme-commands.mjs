#!/usr/bin/env node
// scripts/check-readme-commands.mjs — README 里每一条命令都真跑一遍。
//
// 判据是「有没有未捕获异常」，不是「退出码是不是 0」。
// 理由：analyze 发现不一致时**应该**退出 1，证据不足时**应该**退出 3。
// 拿退出码 0 当唯一标准，会逼着人把这两种正常结果当成失败，最后只能给命令加 `|| true`。
//
// 所以这里查两件事，缺一不可：
//   1. stderr 里没有异常栈（未捕获异常 / TypeError / node:internal …）
//   2. 退出码落在 README §六 退出码表声明的范围内
//
// 只输出一个问题列表 —— 分成两个列表，第二个列表就没人看。

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

const problems = [];
const add = (cmd, message) => problems.push(`\`${cmd}\`：${message}`);

/** 去掉行尾的 ` # 注释`。README 里没有带引号的 #，不必处理引号。 */
function stripComment(s) {
  const m = /\s+#\s/.exec(s);
  return m ? s.slice(0, m.index) : s;
}

// ── 1. 从 README 抽出所有 bash 块里的命令 ──────────────────────────────
function extractCommands(markdown) {
  const out = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^```bash\s*$/.test(lines[i])) continue;
    const body = [];
    i++;
    while (i < lines.length && !/^```\s*$/.test(lines[i])) {
      body.push(lines[i]);
      i++;
    }
    // `\` 续行拼回一条命令
    let buf = '';
    for (const raw of body) {
      const line = raw.trim();
      if (!line) continue;
      if (line.endsWith('\\')) {
        buf += line.slice(0, -1).trim() + ' ';
        continue;
      }
      buf += line;
      out.push(stripComment(buf).trim());
      buf = '';
    }
    if (buf.trim()) out.push(stripComment(buf).trim());
  }
  return out;
}

const ALL = extractCommands(README);

// 带占位符（<repo>、...）的是给人看的模板，不能跑 —— 但必须显式跳过并说出来，
// 悄悄跳过等于「假装查过了」。
const skipped = ALL.filter((c) => /[<>]|\.\.\./.test(c));
const runnable = ALL.filter((c) => !/[<>]|\.\.\./.test(c));

// ── 2. 退出码契约必须写在 README 里 ────────────────────────────────────
const exitTable = new Set(
  [...README.matchAll(/^\|\s*([0-3])\s*\|/gm)].map((m) => Number(m[1])),
);
for (const code of [0, 1, 2, 3]) {
  if (!exitTable.has(code)) add('README.md', `退出码表缺 ${code} —— 脚本要按它判契约，它不在就没法判`);
}

// ── 3. README 提到的 `npm run X` 必须真的存在，package.json 的脚本必须有说明 ──
// 内联代码里的命令不会被下面那轮执行（否则 check:readme 会自己调自己），
// 但它们同样是「README 承诺能跑的东西」。两个方向都查：
//   README 提到、package.json 没有  → 文档骗人
//   package.json 有、README 没提    → 孤儿脚本，没人知道该在什么时候跑
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const scriptNames = new Set(Object.keys(PKG.scripts ?? {}));
const mentioned = new Set([...README.matchAll(/npm run ([a-z][\w:]*)/g)].map((m) => m[1]));

for (const name of mentioned) {
  if (!scriptNames.has(name)) add(`npm run ${name}`, 'README 提到了这个脚本，但 package.json 里没有');
}
for (const name of scriptNames) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = name === 'test' ? /npm (?:run )?test\b/ : new RegExp(`npm run ${escaped}\\b`);
  if (!re.test(README)) add('package.json', `脚本 ${name} 在 README 里没有任何说明（孤儿脚本）`);
}

// ── 4. 逐条跑 ──────────────────────────────────────────────────────────
const EXCEPTION = /(?:^|\n)\s*(?:Uncaught\s+)?(?:TypeError|RangeError|ReferenceError|SyntaxError|Error)\b|node:internal/;

/** 各子命令允许的退出码。0 通过 / 1 发现问题 / 3 弃权；2 是用法错误，永远不该出现。 */
function allowedCodes(cmd) {
  if (/^npm\s+test\b/.test(cmd) || /^npm\s+run\s+demo\b/.test(cmd)) return [0];
  if (/--help\b/.test(cmd)) return [0];
  const m = /bin\/shardproof\.mjs\s+([a-z]+)/.exec(cmd);
  if (!m) return [0, 1, 3];
  switch (m[1]) {
    case 'analyze':
    case 'compare':
      return [0, 1, 3];
    case 'consistency':
      return [0, 1, 3];
    case 'migrate':
    case 'balance':
    case 'rules':
    case 'keys':
      return [0];
    default:
      return []; // 未知子命令：一定是用例写错了
  }
}

function run(cmd) {
  const parts = cmd.split(/\s+/);
  const bin = parts[0] === 'node' ? process.execPath : parts[0];
  const args = parts[0] === 'node' ? parts.slice(1) : parts.slice(1);
  const r = spawnSync(bin, args, { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
  return { status: r.status, signal: r.signal, out: r.stdout ?? '', err: r.stderr ?? '', error: r.error };
}

const rows = [];
for (const cmd of runnable) {
  const r = run(cmd);
  const allowed = allowedCodes(cmd);
  let note = 'ok';

  if (r.error) {
    note = `无法启动：${r.error.message}`;
    add(cmd, note);
  } else if (r.signal) {
    note = `被信号 ${r.signal} 终止`;
    add(cmd, note);
  } else if (EXCEPTION.test(r.err)) {
    note = `stderr 有异常栈`;
    add(cmd, `抛出未捕获异常：\n${r.err.trim().split('\n').slice(0, 6).join('\n')}`);
  } else if (r.status === 2) {
    note = '退出码 2（用法错误）';
    add(cmd, '退出码 2 表示用法错误 —— README 里的示例自己写错了参数');
  } else if (!allowed.includes(r.status)) {
    note = `退出码 ${r.status}，允许 ${allowed.join('/')}`;
    add(cmd, `退出码 ${r.status} 不在契约内（允许 ${allowed.join(' 或 ')}）`);
  } else if (r.out.trim().length === 0) {
    note = '无输出';
    add(cmd, '命令成功了但没有任何输出 —— 示例大概率没起到示范作用');
  }

  rows.push({ cmd, status: r.status, allowed, note });
}

// ── 输出 ───────────────────────────────────────────────────────────────
console.log('shardproof readme-commands');
console.log('');
console.log(`README 里共 ${ALL.length} 条命令：可执行 ${runnable.length} 条，跳过模板 ${skipped.length} 条`);
for (const s of skipped) console.log(`  跳过（含占位符）：${s}`);
console.log(`npm 脚本：README 提到 ${mentioned.size} 个，package.json 里有 ${scriptNames.size} 个，双向已核对`);
console.log('');
for (const row of rows) {
  console.log(`  [${String(row.status).padStart(2)}] ${row.note.padEnd(24)} ${row.cmd}`);
}
console.log('');

if (problems.length === 0) {
  console.log(`全部 ${runnable.length} 条命令都跑通了，没有未捕获异常，退出码都在契约内。`);
  process.exit(0);
}

console.log(`发现 ${problems.length} 个问题：`);
for (let i = 0; i < problems.length; i++) console.log(`  ${i + 1}. ${problems[i]}`);
process.exit(1);
