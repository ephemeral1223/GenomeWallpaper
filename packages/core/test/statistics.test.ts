import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  countBases,
  canonicalOf,
  mergeBaseCounts,
  gcPercent,
  atPercent,
  gcFraction,
  atFraction,
  gcSkew,
  atSkew,
  letterPercent,
  countKmers,
  sortedKmerEntries,
  shannonEntropy,
} from '../src/statistics.ts';

test('C02: ACGTRYN base counts, canonical, ambiguous, GC%, fractions', () => {
  const c = countBases('ACGTRYN');
  assert.equal(c.lengthBp, 7);
  assert.equal(c.a, 1);
  assert.equal(c.c, 1);
  assert.equal(c.g, 1);
  assert.equal(c.t, 1);
  assert.equal(c.ambiguous, 3); // R, Y, N
  assert.equal(canonicalOf(c), 4);

  const gc = gcPercent(c);
  assert.equal(gc.reasonCode, null);
  assert.ok(gc.value !== null);
  const gcValue = gc.value;
  assert.ok(Math.abs(gcValue - 50) < 1e-9); // GC = 50%

  const fracA = letterPercent('A', c);
  assert.equal(fracA.reasonCode, null);
  assert.ok(fracA.value !== null && Math.abs(fracA.value - 100 / 7) < 1e-9);
});

test('C03: all-N canonical GC unavailable; all-A GC=0; both GC skew unavailable', () => {
  const n = countBases('NNN');
  assert.deepEqual(gcPercent(n), { value: null, reasonCode: 'CANONICAL_ZERO' });
  assert.deepEqual(gcSkew(n), { value: null, reasonCode: 'G_PLUS_C_ZERO' });

  const a = countBases('AAAA');
  assert.deepEqual(gcPercent(a), { value: 0, reasonCode: null });
  assert.deepEqual(gcSkew(a), { value: null, reasonCode: 'G_PLUS_C_ZERO' });
});

test('atPercent and atSkew follow the contract denominator rules', () => {
  const a = countBases('AAAA');
  assert.deepEqual(atPercent(a), { value: 100, reasonCode: null });
  // all-A: atSkew = (A-T)/(A+T) = 1 (A+T != 0)
  assert.deepEqual(atSkew(a), { value: 1, reasonCode: null });
  // all-N: canonical zero -> atPercent unavailable, atSkew a+t=0 -> unavailable
  const n = countBases('NNN');
  assert.deepEqual(atPercent(n), { value: null, reasonCode: 'CANONICAL_ZERO' });
  assert.deepEqual(atSkew(n), { value: null, reasonCode: 'A_PLUS_T_ZERO' });
});

test('gcFraction/atFraction hold the [0,1] value the DTO stores (0.5, never 50)', () => {
  const c = countBases('ACGTRYN');
  const gf = gcFraction(c);
  assert.ok(gf.value !== null && Math.abs(gf.value - 0.5) < 1e-12); // stored 0.5
  const gp = gcPercent(c);
  assert.ok(gp.value !== null && Math.abs(gp.value - 50) < 1e-9); // displayed 50
  assert.ok(gf.value !== gp.value, 'fraction and percent must not be interchangeable');

  const allA = countBases('AAAA');
  assert.deepEqual(atFraction(allA), { value: 1, reasonCode: null });
  assert.deepEqual(gcFraction(countBases('NNN')), { value: null, reasonCode: 'CANONICAL_ZERO' });
  assert.deepEqual(atFraction(countBases('NNN')), { value: null, reasonCode: 'CANONICAL_ZERO' });
});

test('C16: merge integer counts first, then ratio (never average percentages)', () => {
  const merged = mergeBaseCounts([countBases('G'), countBases('AAAAAAAAA')]);
  assert.equal(merged.lengthBp, 10);
  assert.equal(merged.g, 1);
  assert.equal(merged.a, 9);
  const gc = gcPercent(merged);
  assert.ok(gc.value !== null && Math.abs(gc.value - 10) < 1e-9); // 10%, not 50%
});

test('merge preserves length and does not lose ambiguous', () => {
  const merged = mergeBaseCounts([countBases('ACGT'), countBases('NN')]);
  assert.equal(merged.lengthBp, 6);
  assert.equal(merged.ambiguous, 2);
});

test('letterPercent uses total as denominator (incl. ambiguous)', () => {
  const c = countBases('ACGTRYN');
  const fracA = letterPercent('A', c);
  assert.ok(fracA.value !== null && Math.abs(fracA.value - 100 / 7) < 1e-9);
});

test('k-mer golden: linear AAA -> AA count 2; circular AAA -> AA count 3', () => {
  const lin = countKmers('AAA', 2, 'linear');
  assert.equal(lin.counts.get('AA'), 2);
  assert.equal(lin.validWindows, 2);
  const circ = countKmers('AAA', 2, 'circular');
  assert.equal(circ.counts.get('AA'), 3); // each start once, crossing origin allowed
  assert.equal(circ.validWindows, 3);
});

test('k-mer: non-ACGT windows are skipped and not counted in the denominator', () => {
  // 'ANAA' linear k=2: only trailing AA once
  const lin = countKmers('ANAA', 2, 'linear');
  assert.equal(lin.counts.get('AA'), 1);
  assert.equal(lin.validWindows, 1);
  assert.equal(lin.totalWindows, 3);
});

test('k-mer: N < k does not loop multiple turns for circular', () => {
  // N=2, k=3 -> no windows at all (must not wrap repeatedly)
  const circ = countKmers('AC', 3, 'circular');
  assert.equal(circ.counts.size, 0);
  assert.equal(circ.validWindows, 0);
  assert.equal(circ.totalWindows, 0);
});

test('k-mer deterministic sorted output', () => {
  const lin = countKmers('ACGC', 2, 'linear');
  // windows: AC, CG, and GC is at [1,3)=CG,[2,4)=GC -> AC, CG, GC
  const sorted = sortedKmerEntries(lin);
  assert.deepEqual(
    sorted,
    [
      ['AC', 1],
      ['CG', 1],
      ['GC', 1],
    ],
  );
});

test('Shannon entropy golden: AAAA=0, ACGT=2 bits/base; all-N unavailable', () => {
  assert.deepEqual(shannonEntropy(countBases('AAAA')), { value: 0, reasonCode: null });
  const acgt = shannonEntropy(countBases('ACGT'));
  assert.equal(acgt.reasonCode, null);
  assert.ok(acgt.value !== null && Math.abs(acgt.value - 2) < 1e-9);
  assert.deepEqual(shannonEntropy(countBases('NNN')), { value: null, reasonCode: 'CANONICAL_ZERO' });
});

test('property: chunked counting equals whole-count for any split', () => {
  const seq = 'ACGTRYNACGTTGCA';
  const whole = countBases(seq);
  const half = seq.length >> 1;
  const merged = mergeBaseCounts([countBases(seq.slice(0, half)), countBases(seq.slice(half))]);
  assert.deepEqual(merged, whole);
});

test('property: rotating a circular origin does not change composition', () => {
  const seq = 'ACGTTGCA';
  const base = countBases(seq);
  for (let rot = 0; rot < seq.length; rot++) {
    const rotated = seq.slice(rot) + seq.slice(0, rot);
    const c = countBases(rotated);
    // composition identical regardless of origin
    assert.equal(c.a, base.a);
    assert.equal(c.c, base.c);
    assert.equal(c.g, base.g);
    assert.equal(c.t, base.t);
    assert.equal(c.ambiguous, base.ambiguous);
    assert.equal(c.lengthBp, base.lengthBp);
  }
});
