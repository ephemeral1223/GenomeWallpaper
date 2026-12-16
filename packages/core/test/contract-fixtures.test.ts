import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countBases, countKmers, gcFraction, gcPercent, gcSkew, atSkew, canonicalOf } from '../src/statistics.ts';
import { reverseComplement } from '../src/alphabet.ts';
import { extractWindow, windowIntervals } from '../src/window.ts';
import { extractLocation } from '../src/location.ts';
import { InputError } from '../src/errors.ts';
import type { LocationNode, Topology } from '../src/types.ts';

interface CompositionCase {
  id: string;
  kind: 'composition';
  sequence: string;
  expected: {
    a?: number; c?: number; g?: number; t?: number; ambiguous?: number;
    lengthBp?: number; canonical?: number;
    gcPercent?: number; gcFraction?: number; gcSkew?: number; atSkew?: number;
    gcPercentValue?: number | null; gcPercentReason?: string | null;
    gcSkewValue?: number | null; gcSkewReason?: string | null;
    atSkewValue?: number | null;
  };
}
interface ReverseComplementCase { id: string; kind: 'reverseComplement'; sequence: string; expected: { sequence: string } }
interface CircularWindowCase {
  id: string; kind: 'circularWindow'; sequence: string; start: number; length: number;
  expected: { sequence: string; intervals: number[][] };
}
interface LinearWindowErrorCase { id: string; kind: 'linearWindowError'; sequence: string; start: number; length: number; expected: { code: string } }
interface LocationCase { id: string; kind: 'location'; sequence: string; location: LocationNode; expected: { status: string; sequence: string } }
interface KmerCase { id: string; kind: 'kmer'; sequence: string; k: 2 | 3; expected: { validWindows: number; totalWindows: number } }
type FixtureCase = CompositionCase | ReverseComplementCase | CircularWindowCase | LinearWindowErrorCase | LocationCase | KmerCase;

const fixturePath = new URL('../../../tests/fixtures/science/contract-cases.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { cases: FixtureCase[] };

const cases = fixture.cases;
assert.ok(cases.length >= 9, 'fixture must keep every contract case');

function near(actual: number | null, expected: number, label: string): void {
  assert.ok(actual !== null, label + ' must be computable');
  assert.ok(Math.abs(actual - expected) < 1e-9, label + ' expected ' + String(expected) + ' got ' + String(actual));
}

for (const c of cases) {
  test('fixture ' + c.id, () => {
    switch (c.kind) {
      case 'composition': {
        const counts = countBases(c.sequence);
        const e = c.expected;
        if (e.a !== undefined) assert.equal(counts.a, e.a);
        if (e.c !== undefined) assert.equal(counts.c, e.c);
        if (e.g !== undefined) assert.equal(counts.g, e.g);
        if (e.t !== undefined) assert.equal(counts.t, e.t);
        if (e.ambiguous !== undefined) assert.equal(counts.ambiguous, e.ambiguous);
        if (e.lengthBp !== undefined) assert.equal(counts.lengthBp, e.lengthBp);
        if (e.canonical !== undefined) assert.equal(canonicalOf(counts), e.canonical);
        if (e.gcPercent !== undefined) near(gcPercent(counts).value, e.gcPercent, 'gcPercent');
        if (e.gcFraction !== undefined) near(gcFraction(counts).value, e.gcFraction, 'gcFraction');
        if (e.gcSkew !== undefined) near(gcSkew(counts).value, e.gcSkew, 'gcSkew');
        if (e.atSkew !== undefined) near(atSkew(counts).value, e.atSkew, 'atSkew');
        if (e.gcPercentValue !== undefined) {
          assert.equal(gcPercent(counts).value, e.gcPercentValue);
          assert.equal(gcPercent(counts).reasonCode, e.gcPercentReason);
        }
        if (e.gcSkewValue !== undefined) {
          assert.equal(gcSkew(counts).value, e.gcSkewValue);
          assert.equal(gcSkew(counts).reasonCode, e.gcSkewReason);
        }
        if (e.atSkewValue != null) near(atSkew(counts).value, e.atSkewValue, 'atSkew');
        return;
      }
      case 'reverseComplement':
        assert.equal(reverseComplement(c.sequence), c.expected.sequence);
        return;
      case 'circularWindow': {
        const topology: Topology = 'circular';
        assert.equal(extractWindow(c.sequence, c.start, c.length, c.sequence.length, topology), c.expected.sequence);
        const intervals = windowIntervals(c.start, c.length, c.sequence.length, topology);
        assert.deepEqual(intervals.map((i) => [i.start, i.end]), c.expected.intervals);
        return;
      }
      case 'linearWindowError': {
        assert.throws(
          () => extractWindow(c.sequence, c.start, c.length, c.sequence.length, 'linear'),
          (err: unknown) => err instanceof InputError && err.code === c.expected.code,
        );
        return;
      }
      case 'location': {
        const r = extractLocation(c.location, c.sequence, c.sequence.length);
        assert.equal(r.status, c.expected.status);
        if (r.status === 'exact') assert.equal(r.sequence, c.expected.sequence);
        return;
      }
      case 'kmer': {
        const r = countKmers(c.sequence, c.k, 'linear');
        assert.equal(r.validWindows, c.expected.validWindows);
        assert.equal(r.totalWindows, c.expected.totalWindows);
        return;
      }
    }
  });
}
