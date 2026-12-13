// test/docs.test.mjs — README 里贴出来的输出，必须与实测逐字节一致。
//
// 两种东西要分开：
//   完整输出  文本块首行以 `shardproof ` 开头 —— 必须逐字节相等，多一行少一行都算不符。
//   节选      明确标了「节选」—— 只要求每一行按顺序出现在实测输出里。
// 为什么节选也要查：只查「能跑通」的话，输出格式改了、数字变了，README 照样绿。
//
// 配对规则：文本块归属「前面最近的那个 bash 块」，且两者之间不能出现标题或另一个代码块。
// 没有这条限制，§八 的偏斜键数字块会被错配到 §六 的 rules 命令上 —— 那就成了假绿灯。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

/** 把 README 切成有序的条目：正文行与代码块 */
function scan(text) {
  const lines = text.split('\n');
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(\w*)\s*$/.exec(lines[i]);
    if (!open) {
      items.push({ kind: 'line', text: lines[i] });
      continue;
    }
    const lang = open[1];
    const body = [];
    i++;
    while (i < lines.length && !/^```\s*$/.test(lines[i])) {
      body.push(lines[i]);
      i++;
    }
    items.push({ kind: 'fence', lang, body: body.join('\n') });
  }
  return items;
}

/** bash 块里的 `\` 续行要拼回一条命令；行尾的 ` # 注释` 要去掉 */
function joinContinuations(body) {
  const out = [];
  let buf = '';
  const stripComment = (s) => {
    const m = /\s+#\s/.exec(s);
    return m ? s.slice(0, m.index) : s;
  };
  for (const raw of body.split('\n')) {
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
  return out;
}

function collectExamples() {
  const items = scan(README);
  const found = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== 'fence' || it.lang !== 'bash') continue;
    const cmds = joinContinuations(it.body);
    if (cmds.length !== 1) continue; // 多条命令的块后面挂的输出无法归属
    const cmd = cmds[0];
    if (!cmd.startsWith('node bin/shardproof.mjs ')) continue;

    let paired = null;
    for (let j = i + 1; j < items.length; j++) {
      const nx = items[j];
      if (nx.kind === 'fence') {
        if (nx.lang === 'text') paired = nx;
        break; // 遇到任何代码块就停止；不是 text 就不配对
      }
      if (/^#{1,4}\s/.test(nx.text)) break; // 跨章节不配对
    }
    if (!paired) continue;
    found.push({ cmd, expected: paired.body });
  }
  return found;
}

const EXAMPLES = collectExamples();

function runExample(cmd) {
  const parts = cmd.split(/\s+/);
  const r = spawnSync(process.execPath, parts.slice(1), { cwd: ROOT, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

/** 只报第一处差异，避免 60 行整段刷屏 */
function firstDiff(actual, expected) {
  const a = actual.split('\n');
  const e = expected.split('\n');
  const n = Math.max(a.length, e.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== e[i]) {
      return `第 ${i + 1} 行起不一致\n  实测：${JSON.stringify(a[i])}\n  README：${JSON.stringify(e[i])}`;
    }
  }
  return '（无差异）';
}

test('README 里能找到可核对的输出示例', () => {
  assert.ok(EXAMPLES.length >= 4, `只配对到 ${EXAMPLES.length} 个示例，检查 README 的代码块结构`);
});

for (const ex of EXAMPLES) {
  test(`README 输出对账：${ex.cmd}`, () => {
    const { code, out, err } = runExample(ex.cmd);
    assert.notEqual(code, 2, `命令本身写错了（退出码 2）：${err}`);
    assert.equal(err, '', `成功的命令不该往 stderr 写东西：${err}`);

    const expected = ex.expected.replace(/\n+$/, '');
    const actual = out.replace(/\n+$/, '');

    if (/^shardproof /.test(expected)) {
      assert.equal(actual, expected, `完整输出不一致：\n${firstDiff(actual, expected)}`);
      return;
    }

    // 节选：逐行按顺序出现即可
    const hay = actual.split('\n');
    let at = 0;
    for (const line of expected.split('\n')) {
      if (!line.trim()) continue;
      const hit = hay.indexOf(line, at);
      assert.notEqual(hit, -1, `节选里的这一行在实测输出中找不到，或顺序不对：\n  ${line}\n\n实测输出：\n${actual}`);
      at = hit + 1;
    }
  });
}
