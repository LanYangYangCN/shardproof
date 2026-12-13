import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, checkAppendOnly, RULES, RULE_BY_CODE, VERDICTS } from '../src/verdict.mjs';

function ctx(over = {}) {
  const base = {
    scheme: { type: 'ring', nodes: ['a', 'b', 'c'], params: { vnodes: 160 } },
    next: { nodes: ['a', 'b', 'c', 'd'] },
    consistency: {
      violated: 0,
      total: 10000,
      violatedRatio: 0,
      violatedRatioOfStable: 0,
      movedToNew: 2500,
      stayed: 7500,
      examples: [],
    },
    migration: { total: 10000, ratio: 0.25, weightedRatio: 0.25 },
    crosscheck: {
      ok: true,
      expected: { ratio: 0.25, detail: '1/4', kind: 'closed-form' },
      measured: 0.25,
      diff: 0,
      tolerance: { margin: 0.01, sd: 0.002 },
      status: 'agree',
    },
    balance: { maxOverMean: 1.05, weightedMaxOverMean: 1.05, emptyNodes: 0 },
    opts: { minSample: 2000, maxImbalance: 1.5, lowerBound: 0.25 },
  };
  return { ...base, ...over };
}

test('健康场景：无发现、判定 HEALTHY、退出码 0', () => {
  const r = evaluate(ctx());
  assert.deepEqual(r.findings, []);
  assert.equal(r.verdict, VERDICTS.HEALTHY);
  assert.equal(r.exitCode, 0);
});

test('SP001 一致性违例 → NON-CONSISTENT，退出码 1', () => {
  const r = evaluate(ctx({ consistency: { ...ctx().consistency, violated: 5000, violatedRatio: 0.5 } }));
  assert.equal(r.verdict, VERDICTS.NON_CONSISTENT);
  assert.equal(r.exitCode, 1);
  assert.ok(r.findings.some((f) => f.code === 'SP001'));
});

test('SP020 互证不一致 → UNVERIFIED，退出码 3（不是 1）', () => {
  const r = evaluate(
    ctx({
      crosscheck: {
        ok: false,
        expected: { ratio: 0.25, detail: '1/4' },
        measured: 0.9,
        diff: 0.65,
        tolerance: { margin: 0.01, sd: 0.002 },
        status: 'above',
      },
    }),
  );
  assert.equal(r.verdict, VERDICTS.UNVERIFIED);
  assert.equal(r.exitCode, 3, '证据不可信必须与「算出来是坏的」分开');
  assert.ok(r.findings.some((f) => f.code === 'SP020'));
});

test('SP021 样本不足 → UNVERIFIED，退出码 3', () => {
  const r = evaluate(ctx({ migration: { total: 100, ratio: 0.25, weightedRatio: 0.25 } }));
  assert.equal(r.verdict, VERDICTS.UNVERIFIED);
  assert.equal(r.exitCode, 3);
  const f = r.findings.find((x) => x.code === 'SP021');
  assert.ok(f, '缺少 SP021');
  assert.match(f.detail, /100/);
});

test('SP010 负载失衡 → 退出码 1', () => {
  const r = evaluate(ctx({ balance: { maxOverMean: 2.4, weightedMaxOverMean: 2.4, emptyNodes: 0 } }));
  assert.equal(r.exitCode, 1);
  assert.ok(r.findings.some((f) => f.code === 'SP010'));
});

test('SP011 空节点 → 退出码 1', () => {
  const r = evaluate(ctx({ balance: { maxOverMean: 1.1, weightedMaxOverMean: 1.1, emptyNodes: 2 } }));
  assert.equal(r.exitCode, 1);
  const f = r.findings.find((x) => x.code === 'SP011');
  assert.ok(f);
  assert.match(f.detail, /2/);
});

test('SP012 加权失衡只在加权明显更差时才报（避免重复计 SP010）', () => {
  const worse = evaluate(ctx({ balance: { maxOverMean: 1.05, weightedMaxOverMean: 2.5, emptyNodes: 0 } }));
  assert.ok(worse.findings.some((f) => f.code === 'SP012'));
  const same = evaluate(ctx({ balance: { maxOverMean: 1.05, weightedMaxOverMean: 1.06, emptyNodes: 0 } }));
  assert.equal(same.findings.some((f) => f.code === 'SP012'), false, '加权几乎没变时不该报 SP012');
});

test('SP030 只对环方案且 vnodes 过少时触发', () => {
  const ring = evaluate(
    ctx({ scheme: { type: 'ring', nodes: ['a', 'b', 'c'], params: { vnodes: 8 } } }),
  );
  assert.ok(ring.findings.some((f) => f.code === 'SP030'));
  const rdv = evaluate(
    ctx({ scheme: { type: 'rendezvous', nodes: ['a', 'b', 'c'], params: { vnodes: 8 } } }),
  );
  assert.equal(rdv.findings.some((f) => f.code === 'SP030'), false, 'rendezvous 没有虚拟节点概念');
});

test('SP031 jump 非追加插入 → NON-CONSISTENT，退出码 1', () => {
  const r = evaluate(
    ctx({
      scheme: { type: 'jump', nodes: ['a', 'b', 'c'], params: {} },
      next: { nodes: ['a', 'd', 'b', 'c'] },
      crosscheck: null,
    }),
  );
  assert.equal(r.verdict, VERDICTS.NON_CONSISTENT);
  assert.equal(r.exitCode, 1);
  assert.ok(r.findings.some((f) => f.code === 'SP031'));
});

test('SP040 搬迁量高于下界 → SUBOPTIMAL，退出码 1', () => {
  const r = evaluate(
    ctx({
      scheme: { type: 'modulo', nodes: ['a', 'b', 'c'], params: {} },
      migration: { total: 10000, ratio: 0.75, weightedRatio: 0.75 },
      crosscheck: { ...ctx().crosscheck, expected: { ratio: 0.75, detail: '1 - gcd(3,4)/4' } },
    }),
  );
  assert.equal(r.verdict, VERDICTS.SUBOPTIMAL);
  assert.equal(r.exitCode, 1);
  const f = r.findings.find((x) => x.code === 'SP040');
  assert.ok(f);
  assert.match(f.detail, /3\.00 倍/);
});

test('checkAppendOnly 的三种情形', () => {
  assert.deepEqual(checkAppendOnly(['a', 'b'], ['a', 'b', 'c']), { appendOnly: true, firstDiff: -1 });
  assert.deepEqual(checkAppendOnly(['a', 'b'], ['a', 'c', 'b']), { appendOnly: false, firstDiff: 1 });
  assert.deepEqual(checkAppendOnly(['a', 'b'], ['a', 'b']), { appendOnly: false, firstDiff: 0 });
});

test('规则表自洽：码唯一、severity 合法、why 非空', () => {
  const codes = RULES.map((r) => r.code);
  assert.equal(new Set(codes).size, codes.length, '规则码有重复');
  assert.equal(RULE_BY_CODE.size, RULES.length);
  for (const r of RULES) {
    assert.match(r.code, /^SP\d{3}$/);
    assert.ok(['error', 'warn', 'info'].includes(r.severity), `${r.code} severity 非法`);
    assert.ok(r.why.length > 10, `${r.code} 缺少 why`);
  }
});
