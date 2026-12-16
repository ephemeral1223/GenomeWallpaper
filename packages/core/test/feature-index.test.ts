import { test } from 'vitest';
import assert from 'node:assert/strict';
import { FeatureRangeIndex } from '../src/feature-index.ts';
import type { Feature, FeaturePart } from '../src/types.ts';
import { InputError } from '../src/errors.ts';

function part(start: number, end: number): FeaturePart {
  return {
    sourcePartId: null,
    start,
    end,
    strand: '+',
    phase: null,
    partialStart: false,
    partialEnd: false,
  };
}

function feature(id: string, recordId: string, parts: FeaturePart[]): Feature {
  return {
    id,
    recordId,
    type: 'gene',
    label: id,
    parentIds: [],
    location: { kind: 'join', children: [] },
    rawLocation: null,
    parts,
    sourceParts: [],
    biologicalPartOrder: null,
    strand: '+',
    qualifiers: {},
    evidence: 'imported',
    sourceFileIds: [],
    extractionStatus: 'exact',
    diagnosticCodes: [],
  };
}

const REC = 'rec1';

test('feature index: point query returns containing span', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  idx.add(feature('f1', REC, [part(100, 200)]));
  const res = idx.queryPoint(150);
  assert.equal(res.total, 1);
  assert.equal(res.spans[0]?.feature.id, 'f1');
});

test('feature index: empty query window', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  idx.add(feature('f1', REC, [part(100, 200)]));
  const res = idx.query(500, 600);
  assert.equal(res.total, 0);
});

test('feature index: half-open overlap semantics (end exclusive)', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  idx.add(feature('f1', REC, [part(100, 200)]));
  // Query [200,210) does NOT overlap the right-open span ending at 200.
  assert.equal(idx.query(200, 210).total, 0);
  // Query [0,100) does NOT overlap the span starting at 100.
  assert.equal(idx.query(0, 100).total, 0);
  // Query [99,101) overlaps.
  assert.equal(idx.query(99, 101).total, 1);
});

test('feature index: multi-part feature returns a span per part', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  idx.add(feature('f1', REC, [part(10, 20), part(50, 60)]));
  const res = idx.query(0, 1000);
  // Spans are per genomic part; the public page below counts this as one feature.
  assert.equal(res.total, 2);
  assert.ok(res.spans.every((s) => s.feature.id === 'f1'));
});

test('feature page: a multi-part feature is one logical item, total is features not spans', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  idx.add(feature('f1', REC, [part(10, 20), part(50, 60)]));
  idx.add(feature('f2', REC, [part(30, 40)]));
  const page = idx.queryPage('rev-1', 0, 1000);
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map((f) => f.id), ['f1', 'f2']);
  assert.equal(page.datasetRevision, 'rev-1');
  assert.equal(page.recordId, REC);
  assert.equal(page.schemaVersion, 1);
  // The span-level query still reports both pieces for track drawing.
  assert.equal(idx.query(0, 1000).total, 3);
});

test('feature page: parts partly outside the window still count once, ordered by first visible part', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  idx.add(feature('straddler', REC, [part(80, 120), part(200, 240)]));
  idx.add(feature('inside', REC, [part(150, 160)]));
  const page = idx.queryPage('rev-1', 100, 260);
  assert.equal(page.total, 2);
  // 'inside' starts at 150; 'straddler' is first *visible* at its clipped 100? No:
  // ordering uses the feature's own part start (80), so 'straddler' leads.
  assert.deepEqual(page.items.map((f) => f.id), ['straddler', 'inside']);
});

test('feature page: paging is stable and offset/limit slice only items', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  for (let i = 0; i < 10; i++) idx.add(feature(`f${i}`, REC, [part(i * 10, i * 10 + 5)]));
  const first = idx.queryPage('rev-1', 0, 1000, 0, 4);
  const second = idx.queryPage('rev-1', 0, 1000, 4, 4);
  assert.equal(first.total, 10);
  assert.equal(second.total, 10);
  assert.deepEqual(first.items.map((f) => f.id), ['f0', 'f1', 'f2', 'f3']);
  assert.deepEqual(second.items.map((f) => f.id), ['f4', 'f5', 'f6', 'f7']);
  assert.equal(second.offset, 4);
  assert.equal(second.limit, 4);
  const tail = idx.queryPage('rev-1', 0, 1000, 8, 4);
  assert.deepEqual(tail.items.map((f) => f.id), ['f8', 'f9']);
  // A feature past the offset beyond the end yields no items but the true total.
  const empty = idx.queryPage('rev-1', 0, 1000, 40, 4);
  assert.equal(empty.total, 10);
  assert.deepEqual(empty.items, []);
});

test('feature page: circular feature spanning the origin is one feature in both windows', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  // Display parts of a circular feature that wraps: [990,1000) then [0,10).
  idx.add(feature('wrap', REC, [part(990, 1000), part(0, 10)]));
  const left = idx.queryPage('rev-1', 980, 1000);
  const right = idx.queryPage('rev-1', 0, 20);
  assert.equal(left.total, 1);
  assert.equal(right.total, 1);
  assert.equal(left.items[0]?.id, 'wrap');
  assert.equal(right.items[0]?.id, 'wrap');
});

test('feature page: rejects a non-positive limit and a negative offset', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  assert.throws(
    () => idx.queryPage('rev-1', 0, 10, 0, 0),
    (e: unknown) => e instanceof InputError && e.code === 'INVALID_RANGE',
  );
  assert.throws(
    () => idx.queryPage('rev-1', 0, 10, -1, 10),
    (e: unknown) => e instanceof InputError && e.code === 'INVALID_RANGE',
  );
});

test('feature index: out-of-bounds part rejected on insert', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  assert.throws(
    () => idx.add(feature('bad', REC, [part(900, 2000)])),
    (e: unknown) => e instanceof InputError && e.code === 'OUT_OF_BOUNDS',
  );
});

test('feature index: mismatched recordId rejected', () => {
  const idx = new FeatureRangeIndex(REC, 1000);
  assert.throws(
    () => idx.add(feature('f1', 'other', [part(0, 10)])),
    (e: unknown) => e instanceof InputError && e.code === 'MISMATCHED_RECORD',
  );
});

test('feature index: negative length rejected', () => {
  assert.throws(
    () => new FeatureRangeIndex(REC, -5),
    (e: unknown) => e instanceof InputError && e.code === 'INVALID_RANGE',
  );
});
