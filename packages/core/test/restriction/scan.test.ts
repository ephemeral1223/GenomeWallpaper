import { test } from 'vitest';
import assert from 'node:assert/strict';
import { getEnzyme } from '../../src/restriction/catalog.ts';
import { scanEnzyme } from '../../src/restriction/scan.ts';

const eco = getEnzyme('EcoRI')!;
const bsa = getEnzyme('BsaI')!;

test('C07: AAAAGAATTCTTTT + EcoRI -> single definite hit, motif [4,10), top=5 bottom=9', () => {
  const ref = 'AAAAGAATTCTTTT';
  const hits = scanEnzyme(eco, ref, { recordId: 'r', topology: 'linear' });
  assert.equal(hits.length, 1);
  const h = hits[0]!;
  assert.equal(h.certainty, 'definite');
  assert.equal(h.recognitionStart, 4);
  assert.equal(h.recognitionLengthBp, 6);
  assert.equal(h.topCutBoundary, 5);
  assert.equal(h.bottomCutBoundary, 9);
  assert.equal(h.outOfBounds, false);
});

test('C08: AATTCAAAAG + EcoRI circular start=9 cuts 0,4; linear no hit', () => {
  const ref = 'AATTCAAAAG';
  const circ = scanEnzyme(eco, ref, { recordId: 'r', topology: 'circular' });
  assert.equal(circ.length, 1);
  assert.equal(circ[0]!.recognitionStart, 9);
  assert.equal(circ[0]!.topCutBoundary, 0);
  assert.equal(circ[0]!.bottomCutBoundary, 4);
  const lin = scanEnzyme(eco, ref, { recordId: 'r', topology: 'linear' });
  assert.equal(lin.length, 0);
});

test('C09: BsaI forward + reverse cuts', () => {
  const fwdRef = 'GGTCTCAAAAAA';
  const fwd = scanEnzyme(bsa, fwdRef, { recordId: 'r', topology: 'linear' });
  const f = fwd.find((h) => h.orientation === '+');
  assert.ok(f);
  assert.equal(f!.recognitionStart, 0);
  assert.equal(f!.topCutBoundary, 7);
  assert.equal(f!.bottomCutBoundary, 11);

  const revRef = 'TTTTTTGAGACC';
  const rev = scanEnzyme(bsa, revRef, { recordId: 'r', topology: 'linear' });
  const rr = rev.find((h) => h.orientation === '-');
  assert.ok(rr);
  assert.equal(rr!.recognitionStart, 6);
  assert.equal(rr!.topCutBoundary, 1);
  assert.equal(rr!.bottomCutBoundary, 5);
});

test('C10: linear GGTCTC + BsaI -> hit but cuts out of bounds (7,11)', () => {
  const hits = scanEnzyme(bsa, 'GGTCTC', { recordId: 'r', topology: 'linear' });
  const h = hits[0]!;
  assert.equal(h.outOfBounds, true);
  assert.equal(h.topCutBoundary, 7);
  assert.equal(h.bottomCutBoundary, 11);
});

test('C11: mask matching possible/definite/no-hit', () => {
  // motif A vs reference R -> possible
  const mA = { ...eco, id: 'mA', recognitionIupac: 'A', topCutOffset: 1, bottomCutOffset: 1 };
  const p = scanEnzyme(mA, 'R', { recordId: 'r', topology: 'linear' });
  assert.equal(p.length, 1);
  assert.equal(p[0]!.certainty, 'possible');

  // motif R vs reference A -> definite
  const mR = { ...eco, id: 'mR', recognitionIupac: 'R', topCutOffset: 1, bottomCutOffset: 1 };
  const d = scanEnzyme(mR, 'A', { recordId: 'r', topology: 'linear' });
  assert.equal(d.length, 1);
  assert.equal(d[0]!.certainty, 'definite');

  // N vs N -> definite
  const mN = { ...eco, id: 'mN', recognitionIupac: 'N', topCutOffset: 1, bottomCutOffset: 1 };
  const dd = scanEnzyme(mN, 'N', { recordId: 'r', topology: 'linear' });
  assert.equal(dd.length, 1);
  assert.equal(dd[0]!.certainty, 'definite');

  // Y vs R -> no FORWARD match (RC('R')='Y' does match, so filter to '+')
  const mY = { ...eco, id: 'mY', recognitionIupac: 'R', topCutOffset: 1, bottomCutOffset: 1 };
  const none = scanEnzyme(mY, 'Y', { recordId: 'r', topology: 'linear' });
  assert.equal(none.filter((h) => h.orientation === '+').length, 0);
});

test('palindrome is not double counted', () => {
  const ref = 'GAATTC';
  const hits = scanEnzyme(eco, ref, { recordId: 'r', topology: 'linear' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.orientation, '+');
});

test('overlapping hits are not missed', () => {
  // motif 'AA' overlapping in 'AAA'
  const mAA = { ...eco, id: 'mAA', recognitionIupac: 'AA', topCutOffset: 1, bottomCutOffset: 1 };
  const hits = scanEnzyme(mAA, 'AAA', { recordId: 'r', topology: 'linear' });
  assert.equal(hits.length, 2);
});

test('short sequence never loops multiple turns (m > N -> no hits)', () => {
  const hits = scanEnzyme(eco, 'GAATTC', { recordId: 'r', topology: 'circular' });
  // N=6 equal to m, one hit expected
  assert.equal(hits.length, 1);
  const short = scanEnzyme(eco, 'ATTC', { recordId: 'r', topology: 'circular' });
  assert.equal(short.length, 0);
});
