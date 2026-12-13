import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, '..', 'bin', 'shardproof.mjs');

function run(args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

test('健康方案退出 0，坏方案退出 1', () => {
  const ok = run(['analyze', '--scheme', 'ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '5000']);
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /判定\s+HEALTHY/);
  const bad = run(['analyze', '--scheme', 'modulo', '--nodes', 'a,b,c', '--add', 'd', '--keys', '5000']);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /判定\s+NON-CONSISTENT/);
});

test('样本不足时退出 3（不是 1，也不是 0）', () => {
  const r = run(['analyze', '--scheme', 'ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '100']);
  assert.equal(r.code, 3);
  assert.match(r.out, /UNVERIFIED/);
  assert.match(r.out, /SP021/);
});

test('用法错误退出 2，并且报错信息写在 stderr', () => {
  const noAdd = run(['analyze', '--scheme', 'ring', '--nodes', 'a,b,c']);
  assert.equal(noAdd.code, 2);
  assert.match(noAdd.err, /缺少 --add/);
  const badScheme = run(['analyze', '--scheme', 'nope', '--nodes', 'a,b,c', '--add', 'd']);
  assert.equal(badScheme.code, 2);
  assert.match(badScheme.err, /未知方案/);
  const badCmd = run(['frobnicate']);
  assert.equal(badCmd.code, 2);
  assert.match(badCmd.err, /未知命令/);
});

test('--json 输出可解析，且关键字段与文本口径一致', () => {
  const r = run(['analyze', '--scheme', 'rendezvous', '--nodes', 'a,b,c', '--add', 'd', '--keys', '5000', '--json']);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.verdict, 'HEALTHY');
  assert.equal(j.scheme, 'rendezvous');
  assert.equal(j.consistency.violated, 0);
  assert.ok(j.crosscheck.ok);
  assert.equal(j.findings.length, 0);
});

test('compare 会把最差的退出码带出来', () => {
  const r = run(['compare', '--schemes', 'modulo,ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '5000']);
  assert.equal(r.code, 1, '含 modulo 的对比必须非零');
  assert.match(r.out, /modulo\s+7[0-9]\./);
  assert.match(r.out, /ring\s+2[0-9]\./);
});

test('jump 中间插入报 SP031，且互证被跳过（不是判成不一致）', () => {
  const r = run(['analyze', '--scheme', 'jump', '--nodes', 'a,b,c', '--add', 'd', '--at', '1', '--keys', '5000']);
  assert.equal(r.code, 1);
  assert.match(r.out, /SP031/);
  assert.match(r.out, /互证\s+跳过/);
});

test('四个视图命令都能单独跑通', () => {
  for (const cmd of ['migrate', 'consistency', 'balance']) {
    const r = run([cmd, '--scheme', 'ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '3000']);
    assert.equal(r.code, 0, `${cmd} 失败：${r.err}`);
    assert.ok(r.out.length > 20, `${cmd} 输出过短`);
  }
});

test('migrate / balance 是描述型命令，小样本也不退出 3', () => {
  // 1000 个键的矩阵本身就是这 1000 个键的完整普查，不存在「样本不足所以不能推断」的问题。
  // 之前这两个命令继承了 analyze 的弃权码，会退出 3 却没有任何一行解释原因 —— 那是误报。
  for (const cmd of ['migrate', 'balance']) {
    const r = run([cmd, '--scheme', 'ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '1000']);
    assert.equal(r.code, 0, `${cmd} 小样本不该退出 ${r.code}：${r.out}`);
  }
});

test('consistency 小样本退出 3，并且把原因写出来', () => {
  const small = run(['consistency', '--scheme', 'ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '100']);
  assert.equal(small.code, 3);
  assert.match(small.out, /证据不足/);
  assert.match(small.out, /min-sample 2000/);

  const enough = run(['consistency', '--scheme', 'ring', '--nodes', 'a,b,c', '--add', 'd', '--keys', '5000']);
  assert.equal(enough.code, 0);

  const violated = run(['consistency', '--scheme', 'modulo', '--nodes', 'a,b,c', '--add', 'd', '--keys', '5000']);
  assert.equal(violated.code, 1);
});

test('rules 列出全部规则码', () => {
  const r = run(['rules']);
  assert.equal(r.code, 0);
  for (const code of ['SP001', 'SP010', 'SP020', 'SP021', 'SP030', 'SP031', 'SP040']) {
    assert.ok(r.out.includes(code), `rules 缺少 ${code}`);
  }
});

test('keys 生成指定条数，且可复现', () => {
  const a = run(['keys', '--keys', '7', '--seed', '3']);
  const b = run(['keys', '--keys', '7', '--seed', '3']);
  assert.equal(a.out, b.out);
  assert.equal(a.out.trim().split('\n').length, 7);
});

test('--help 退出 0 且列出退出码语义', () => {
  const r = run(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /退出码/);
  assert.match(r.out, /3 证据不可信/);
});

test('管道被提前关闭时不抛未捕获异常（EPIPE）', () => {
  // 输出量必须够大才会真的触发 EPIPE —— 小输出会整个塞进管道缓冲区，测不出来
  const r = spawnSync('sh', ['-c', `"${process.execPath}" "${BIN}" keys --keys 200000 | head -1`], {
    encoding: 'utf8',
  });
  assert.equal(r.stdout.trim().split('\n').length, 1);
  assert.equal(r.stderr, '', `管道关闭时 stderr 不该有栈回溯：${r.stderr.slice(0, 200)}`);
});
