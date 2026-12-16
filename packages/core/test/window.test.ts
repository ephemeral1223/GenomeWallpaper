import { test } from 'vitest';
import assert from 'node:assert/strict';
import { windowIntervals, extractWindow, windowStart } from '../src/window.ts';
import { InputError } from '../src/errors.ts';

test('circular window start=8 length=4 on N=10 -> [8,10),[0,2), covers 4 once', () => {
  const iv = windowIntervals(8, 4, 10, 'circular');
  assert.deepEqual(iv, [
    { start: 8, end: 10 },
    { start: 0, end: 2 },
  ]);
  const total = iv.reduce((acc, x) => acc + (x.end - x.start), 0);
  assert.equal(total, 4);
});

test('circular window length=10 covers each base exactly once (never 20)', () => {
  // start=0 -> single [0,10)
  assert.deepEqual(windowIntervals(0, 10, 10, 'circular'), [{ start: 0, end: 10 }]);
  // start=3 -> [3,10),[0,3)
  const iv = windowIntervals(3, 10, 10, 'circular');
  assert.deepEqual(iv, [
    { start: 3, end: 10 },
    { start: 0, end: 3 },
  ]);
  const total = iv.reduce((acc, x) => acc + (x.end - x.start), 0);
  assert.equal(total, 10);
});

test('circular over-length window is reported, never silently clamped', () => {
  assert.throws(
    () => windowIntervals(0, 11, 10, 'circular'),
    (e: unknown) => e instanceof InputError && e.code === 'CIRCULAR_WINDOW_EXCEEDS_LENGTH',
  );
});

test('linear/unknown same out-of-bounds window is explicitly out-of-bounds, not two circular segments', () => {
  for (const topo of ['linear', 'unknown'] as const) {
    assert.throws(
      () => windowIntervals(8, 4, 10, topo),
      (e: unknown) => e instanceof InputError && e.code === 'OUT_OF_BOUNDS',
    );
  }
});

test('linear/unknown in-range window returns a single interval and never joins ends', () => {
  assert.deepEqual(windowIntervals(2, 4, 10, 'linear'), [{ start: 2, end: 6 }]);
  assert.deepEqual(windowIntervals(9, 1, 10, 'unknown'), [{ start: 9, end: 10 }]);
});

test('extractWindow yields the concatenated bases, each once', () => {
  const ref = 'ACGTTGCAACGT'; // length 12
  // linear [2,6) = "GT","AA"? ref.slice(2,6) = "GTTG"
  assert.equal(extractWindow(ref, 2, 4, 12, 'linear'), 'GTTG');
  // circular wrap on N=10: start=8 len=4, reference of length 10
  const circ = '0123456789';
  assert.equal(extractWindow(circ, 8, 4, 10, 'circular'), '8901');
  // zero length
  assert.deepEqual(windowIntervals(0, 0, 10, 'linear'), []);
  assert.equal(extractWindow(ref, 0, 0, 12, 'linear'), '');
});


test('windowStart centres the focus and honours topology', () => {
  // Contract: the left offset is floor((56-1)/2)=27, with focus inside the window.
  assert.equal(windowStart(99, 56, 4361, 'circular'), 72);
  // circular wrap near the origin.
  assert.equal(windowStart(0, 56, 4361, 'circular'), 4334);
  assert.equal(windowStart(2, 56, 4361, 'circular'), 4336);
  // linear clamps instead of wrapping.
  assert.equal(windowStart(0, 56, 4361, 'linear'), 0);
  assert.equal(windowStart(4360, 56, 4361, 'linear'), 4305);
  // a window longer than the record collapses to the whole record.
  assert.equal(windowStart(10, 100, 50, 'linear'), 0);
  assert.equal(windowStart(10, 100, 50, 'circular'), 10);
  assert.equal(windowStart(5, 10, 0, 'linear'), 0);
});

test('windowStart rejects unsafe arguments', () => {
  assert.throws(() => windowStart(1.5, 56, 4361, 'linear'), (e: unknown) => e instanceof InputError);
  assert.throws(() => windowStart(1, -1, 4361, 'linear'), (e: unknown) => e instanceof InputError);
});
