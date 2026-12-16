import { test } from 'vitest';
import assert from 'node:assert/strict';
import { compositionStatistics } from '../src/analysis/composition.ts';

function near(a: number | null, b: number): void {
  assert.ok(a !== null);
  assert.ok(Math.abs(a - b) < 1e-9, `expected ${b}, got ${a}`);
}

test('composition ACGTRYN: counts, GC fraction, entropy', () => {
  const c = compositionStatistics('ACGTRYN', 'linear');
  assert.equal(c.counts.a, 1);
  assert.equal(c.counts.c, 1);
  assert.equal(c.counts.g, 1);
  assert.equal(c.counts.t, 1);
  assert.equal(c.counts.ambiguous, 3);
  near(c.gcFraction.value, 0.5);
  assert.equal(c.symbolCounts['N'], 1);
  assert.equal(c.symbolCounts['R'], 1);
  assert.equal(c.symbolCounts['Y'], 1);
});

test('composition AAA linear k=2 counts 2, circular counts 3', () => {
  const lin = compositionStatistics('AAA', 'linear');
  const circ = compositionStatistics('AAA', 'circular');
  assert.equal(lin.kmers[0]!.counts['AA'], 2);
  assert.equal(lin.kmers[0]!.validItems, 2);
  assert.equal(circ.kmers[0]!.counts['AA'], 3);
  assert.equal(circ.kmers[0]!.validItems, 3);
});

test('composition ANAA: only the trailing AA is valid', () => {
  const c = compositionStatistics('ANAA', 'linear');
  assert.equal(c.kmers[0]!.counts['AA'], 1);
  assert.equal(c.kmers[0]!.validItems, 1);
  assert.equal(c.kmers[0]!.skippedAmbiguousItems, 2);
});

test('composition entropy: AAAA=0, ACGT=2, all-N unavailable', () => {
  assert.equal(compositionStatistics('AAAA', 'linear').shannonBitsPerBase.value, 0);
  near(compositionStatistics('ACGT', 'linear').shannonBitsPerBase.value, 2);
  assert.equal(compositionStatistics('NNN', 'linear').shannonBitsPerBase.value, null);
});

test('composition kmer map has all ACGT keys including zeros', () => {
  const c = compositionStatistics('ACGT', 'linear');
  const k2 = c.kmers[0]!;
  assert.equal(Object.keys(k2.counts).length, 16);
  assert.equal(k2.counts['TT'], 0);
  assert.equal(k2.counts['AC'], 1);
  const k3 = c.kmers[1]!;
  assert.equal(Object.keys(k3.counts).length, 64);
});

test('composition symbol counts has all 15 IUPAC keys', () => {
  const c = compositionStatistics('ACGT', 'linear');
  assert.equal(Object.keys(c.symbolCounts).length, 15);
});
