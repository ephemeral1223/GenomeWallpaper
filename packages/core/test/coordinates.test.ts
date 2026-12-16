import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  externalToInternal,
  internalToExternal,
  externalRoundtrip,
  intervalLength,
  intervalIntersection,
  intervalContains,
  clipInterval,
  normalizeCutBoundary,
  cutBoundariesToInterval,
} from '../src/coordinates.ts';
import { InputError } from '../src/errors.ts';
import type { Interval } from '../src/types.ts';

test('C01: external 1-based inclusive vs internal 0-based half-open', () => {
  assert.deepEqual(externalToInternal(1, 1), { start: 0, end: 1 });
  assert.deepEqual(externalToInternal(1, 10), { start: 0, end: 10 });
  assert.deepEqual(externalToInternal(10, 10), { start: 9, end: 10 });
  assert.deepEqual(internalToExternal(0, 1), { start: 1, end: 1 });
  assert.deepEqual(internalToExternal(9, 10), { start: 10, end: 10 });
});

test('roundtrip has no offset', () => {
  for (const [s, e] of [
    [1, 1],
    [1, 10],
    [3, 7],
    [10, 10],
  ] as const) {
    assert.deepEqual(externalRoundtrip(s, e), { start: s, end: e });
  }
});

test('single base 7 and GFF-style start=end=7 -> [6,7) not zero-length', () => {
  assert.deepEqual(externalToInternal(7, 7), { start: 6, end: 7 });
  assert.equal(intervalLength({ start: 6, end: 7 }), 1);
});

test('interval length, intersection, containment, clip', () => {
  assert.equal(intervalLength({ start: 2, end: 10 }), 8);
  assert.deepEqual(intervalIntersection({ start: 2, end: 10 }, { start: 5, end: 14 }), {
    start: 5,
    end: 10,
  });
  assert.deepEqual(intervalIntersection({ start: 0, end: 2 }, { start: 5, end: 9 }), null);
  assert.equal(intervalContains({ start: 0, end: 10 }, { start: 3, end: 7 }), true);
  assert.equal(intervalContains({ start: 0, end: 10 }, { start: 9, end: 11 }), false);
  assert.deepEqual(clipInterval({ start: -3, end: 20 }, 10), { start: 0, end: 10 });
});

test('invalid coordinates are rejected with stable codes', () => {
  // external end < start
  assert.throws(() => externalToInternal(5, 3), (e: unknown) => e instanceof InputError && e.code === 'INVALID_RANGE');
  // normal interval must be non-empty
  assert.throws(() => intervalLength({ start: 5, end: 5 }), (e: unknown) => e instanceof InputError && e.code === 'INVALID_RANGE');
  // non-safe-integer (decimal)
  assert.throws(() => intervalLength({ start: 1.5, end: 4 }), (e: unknown) => e instanceof InputError);
  // NaN / Infinity are not safe integers
  assert.throws(() => intervalLength({ start: Number.NaN, end: 4 }), (e: unknown) => e instanceof InputError);
  assert.throws(() => intervalLength({ start: 0, end: Number.POSITIVE_INFINITY }), (e: unknown) => e instanceof InputError);
  // beyond the safe-integer range is rejected, not silently rounded
  assert.throws(
    () => intervalLength({ start: 0, end: Number.MAX_SAFE_INTEGER + 1 }),
    (e: unknown) => e instanceof InputError && e.code === 'SAFE_INTEGER_EXCEEDED',
  );
});

test('cut boundary is distinct from a base index and never becomes a one-base interval', () => {
  // circular boundary N normalizes to 0
  assert.equal(normalizeCutBoundary(10, 10, 'circular'), 0);
  assert.equal(normalizeCutBoundary(0, 10, 'circular'), 0);
  assert.equal(normalizeCutBoundary(5, 10, 'circular'), 5);
  // linear/unknown keeps N as the real trailing boundary
  assert.equal(normalizeCutBoundary(10, 10, 'linear'), 10);
  assert.equal(normalizeCutBoundary(10, 10, 'unknown'), 10);
  // a cut pair 123^124 are boundaries, not [122,123)
  const iv = cutBoundariesToInterval(123, 124, 140, 'linear');
  assert.deepEqual(iv, { start: 123, end: 124 });
  // out-of-range boundary is rejected
  assert.throws(() => normalizeCutBoundary(11, 10, 'linear'), (e: unknown) => e instanceof InputError && e.code === 'INVALID_CUT_BOUNDARY');
});

test('property: interval intersection is symmetric', () => {
  const pairs: [Interval, Interval][] = [
    [{ start: 2, end: 10 }, { start: 5, end: 14 }],
    [{ start: 0, end: 2 }, { start: 5, end: 9 }],
    [{ start: 0, end: 5 }, { start: 1, end: 3 }],
  ];
  for (const [a, b] of pairs) {
    assert.deepEqual(intervalIntersection(a, b), intervalIntersection(b, a));
  }
});
