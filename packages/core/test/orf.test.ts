import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { AnalysisOptions, Topology } from '../src/types.ts';
import { analyzeOrf } from '../src/analysis/orf.ts';
import { reverseComplement } from '../src/alphabet.ts';

const OPTS: AnalysisOptions = { orfEnabled: true, orfTableId: 1, orfMinLengthNt: 90 };

function run(reference: string, topology: Topology) {
  return analyzeOrf(reference, topology, OPTS, 'dr', 'ar', 'r0');
}

const O90 = 'ATG' + 'GCT'.repeat(28) + 'TAA';

test('O90: a single positive frame0 candidate of length 90', () => {
  const r = run(O90, 'linear');
  assert.equal(r.status, 'ready');
  assert.equal(r.candidates.length, 1);
  const c = r.candidates[0]!;
  assert.equal(c.strand, '+');
  assert.equal(c.frame, 0);
  assert.equal(c.lengthNt, 90);
  assert.equal(c.startCodon, 'ATG');
  assert.equal(c.stopCodon, 'TAA');
  assert.deepEqual(c.intervals, [{ start: 0, end: 90 }]);
});

test('TTG lead still starts M internally TTG stays L', () => {
  const r = run('TTG' + 'GCT'.repeat(28) + 'TAA', 'linear');
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0]!.startCodon, 'TTG');
  assert.equal(r.candidates[0]!.lengthNt, 90);
});

test('87nt complete ORF is not emitted', () => {
  const r = run('ATG' + 'GCT'.repeat(27) + 'TAA', 'linear');
  assert.equal(r.candidates.length, 0);
});

test('disabled returns disabled with no candidates', () => {
  const r = analyzeOrf(O90, 'linear', { orfEnabled: false, orfTableId: 11, orfMinLengthNt: 90 }, 'dr', 'ar', 'r0');
  assert.equal(r.status, 'disabled');
});

test('circular rotate of O90: start78 span90, intervals cross origin; linear none', () => {
  const rotated = O90.slice(12) + O90.slice(0, 12);
  const lin = run(rotated, 'linear');
  assert.equal(lin.candidates.length, 0);
  const circ = run(rotated, 'circular');
  assert.equal(circ.candidates.length, 1);
  const c = circ.candidates[0]!;
  assert.equal(c.lengthNt, 90);
  assert.equal(c.intervals.length, 2);
  assert.equal(c.intervals[0]!.start, 78);
  assert.equal(c.intervals[0]!.end, 90);
  assert.equal(c.intervals[1]!.start, 0);
  assert.equal(c.intervals[1]!.end, 78);
});

test('S91: O90+C front-12 moved, circular N91 -> start79 frame1 span90', () => {
  const S91 = 'ATG' + 'GCT'.repeat(28) + 'TAA' + 'C';
  const rotated = S91.slice(12) + S91.slice(0, 12);
  assert.equal(rotated.length, 91);
  const r = run(rotated, 'circular');
  const c = r.candidates.find((x) => x.frame === 1 && x.lengthNt === 90);
  assert.ok(c, 'expected a frame1 span90 candidate');
  assert.equal(c!.intervals[0]!.start, 79);
  assert.equal(c!.intervals[0]!.end, 91);
  assert.equal(c!.intervals[1]!.start, 0);
  assert.equal(c!.intervals[1]!.end, 78);
  // linear version must not produce that crossing candidate
  const lin = run(rotated, 'linear');
  assert.ok(!lin.candidates.some((x) => x.lengthNt === 90));
});

test('S177: same physical stop keeps the longest (span177), drops span90', () => {
  const S177 = 'ATG' + 'GCT'.repeat(28) + 'ATG' + 'GCT'.repeat(28) + 'TAA';
  assert.equal(S177.length, 177);
  const rotated = S177.slice(12) + S177.slice(0, 12);
  const r = run(rotated, 'circular');
  const spans = r.candidates.map((c) => c.lengthNt);
  assert.ok(spans.includes(177), `expected a span177 candidate, got ${spans}`);
  assert.ok(!spans.includes(90), `must drop the short span90 candidate, got ${spans}`);
  const longest = r.candidates.reduce((a, b) => (a.lengthNt > b.lengthNt ? a : b));
  assert.equal(longest.lengthNt, 177);
});

test('negative strand: RC of O90 maps back to reference span [0,90) as minus', () => {
  const ref = reverseComplement(O90);
  const r = run(ref, 'linear');
  const c = r.candidates.find((x) => x.strand === '-');
  assert.ok(c);
  assert.equal(c!.lengthNt, 90);
  assert.deepEqual(c!.intervals, [{ start: 0, end: 90 }]);
});

test('minus candidate codons are read at the analysis offset, not at refStart', () => {
  // Flanks move the minus ORF away from a symmetric position: analysis offset 6,
  // reference interval [4,94).
  const ref = 'TTTT' + reverseComplement(O90) + 'CCCCCC';
  const r = run(ref, 'linear');
  const c = r.candidates.find((x) => x.strand === '-');
  assert.ok(c);
  assert.deepEqual(c!.intervals, [{ start: 4, end: 94 }]);
  assert.equal(c!.startCodon, 'ATG');
  assert.equal(c!.stopCodon, 'TAA');
});

test('no-stop sequence yields no candidate', () => {
  const r = run('ATG' + 'GCT'.repeat(30), 'linear');
  assert.equal(r.candidates.length, 0);
});

test('single-pass: many start codons with no stop stays linear-time (no O(N^2) hang)', () => {
  // Thousands of in-frame ATG starts with no stop terminator. The previous
  // scanChain was O(N^2) here (each start scanned to the end); a regression
  // back to that would make this test hang, so it guards the single-pass fix.
  const N = 24_000; // 8,000 codons
  const chain = 'ATG'.repeat(N / 3);
  const startMs = Date.now();
  const r = run(chain, 'linear');
  const elapsed = Date.now() - startMs;
  assert.equal(r.status, 'ready');
  assert.equal(r.candidates.length, 0);
  assert.ok(elapsed < 2000, `scanChain took ${elapsed}ms — likely O(N^2) regression`);
});
