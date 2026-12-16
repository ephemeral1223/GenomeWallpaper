import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  BASE_BIN_BP,
  TILE_MAX_BINS,
  buildBaseBins,
  buildLevelTiles,
  buildMergedTile,
  buildTilesHierarchy,
  maxTileLevel,
  tileBinSizeBp,
} from '../src/tiles.ts';
import { InputError } from '../src/errors.ts';
import { chunkTiles } from '../src/package/encode.ts';
import type { BaseCounts, StatisticsTile } from '../src/types.ts';

function totalOf(tiles: readonly StatisticsTile[]): BaseCounts {
  const total: BaseCounts = { lengthBp: 0, a: 0, c: 0, g: 0, t: 0, ambiguous: 0 };
  for (const tile of tiles) {
    for (const bin of tile.bins) {
      total.lengthBp += bin.counts.lengthBp;
      total.a += bin.counts.a;
      total.c += bin.counts.c;
      total.g += bin.counts.g;
      total.t += bin.counts.t;
      total.ambiguous += bin.counts.ambiguous;
    }
  }
  return total;
}

test('tile bin size hierarchy has no artificial level cap', () => {
  assert.equal(tileBinSizeBp(0), 256);
  assert.equal(tileBinSizeBp(1), 1024);
  assert.equal(tileBinSizeBp(2), 4096);
  assert.equal(tileBinSizeBp(3), 16384);
  assert.equal(tileBinSizeBp(4), 65536);
  assert.equal(tileBinSizeBp(9), 67_108_864);
  assert.equal(tileBinSizeBp(-1), null);
  assert.equal(tileBinSizeBp(1.5), null);
  assert.equal(tileBinSizeBp(64), null);
});

test('the level cap is the smallest level whose bin covers the record', () => {
  assert.equal(maxTileLevel(0), 0);
  assert.equal(maxTileLevel(100), 0);
  assert.equal(maxTileLevel(256), 0);
  assert.equal(maxTileLevel(257), 1);
  assert.equal(maxTileLevel(4361), 3); // 4096 < 4361 <= 16384
  assert.equal(maxTileLevel(8192), 3);
  assert.equal(maxTileLevel(20_000_000), 9); // 16,777,216 < 20e6 <= 67,108,864
});

test('the trailing partial bin keeps its real coverage', () => {
  // 3 full 256bp bins + a 100bp tail: 4361bp pBR322 must lose nothing.
  const seq = 'G'.repeat(256) + 'C'.repeat(256) + 'T'.repeat(256) + 'A'.repeat(100);
  const tile = buildBaseBins('dr1', 'rec1', seq, seq.length);
  assert.equal(tile.bins.length, 4);
  assert.deepEqual(
    tile.bins.map((bin) => [bin.start, bin.end, bin.counts.lengthBp]),
    [
      [0, 256, 256],
      [256, 512, 256],
      [512, 768, 256],
      [768, 868, 100],
    ],
  );
  const total = totalOf([tile]);
  assert.deepEqual(total, { lengthBp: 868, a: 100, c: 256, g: 256, t: 256, ambiguous: 0 });
});

test('a record shorter than one bin is one partial bin, not zero bins', () => {
  const tile = buildBaseBins('dr1', 'rec1', 'ACGTN'.repeat(20), 100);
  assert.equal(tile.bins.length, 1);
  assert.deepEqual([tile.bins[0]?.start, tile.bins[0]?.end], [0, 100]);
  assert.equal(tile.bins[0]?.counts.lengthBp, 100);
});

test('pBR322-sized record ends exactly at the reference length', () => {
  const lengthBp = 4361;
  const seq = 'ACGT'.repeat(Math.ceil(lengthBp / 4)).slice(0, lengthBp);
  const tiles = buildTilesHierarchy('dr1', 'rec1', seq, lengthBp);
  const level0 = tiles.filter((tile) => tile.level === 0);
  assert.equal(level0.length, 1);
  assert.equal(level0[0]?.bins.length, Math.ceil(lengthBp / BASE_BIN_BP));
  const lastBin = level0[0]?.bins.at(-1);
  assert.deepEqual([lastBin?.start, lastBin?.end], [4352, 4361]);
  assert.equal(lastBin?.counts.lengthBp, 9);
  for (const level of new Set(tiles.map((tile) => tile.level))) {
    const total = totalOf(tiles.filter((tile) => tile.level === level));
    assert.equal(total.lengthBp, lengthBp, `level ${level} coverage`);
  }
});

test('buildMergedTile aggregates integer counts and keeps the tail length', () => {
  const seq = 'A'.repeat(256) + 'C'.repeat(256) + 'G'.repeat(256) + 'T'.repeat(256) + 'A'.repeat(100);
  const base = buildBaseBins('dr1', 'rec1', seq, seq.length);
  const m4 = buildMergedTile(base, 4);
  assert.equal(m4.level, 1);
  assert.equal(m4.binSizeBp, 1024);
  assert.deepEqual(
    m4.bins.map((bin) => [bin.start, bin.end]),
    [
      [0, 1024],
      [1024, 1124],
    ],
  );
  const counts = m4.bins[0]?.counts;
  assert.deepEqual(counts && { a: counts.a, c: counts.c, g: counts.g, t: counts.t }, { a: 256, c: 256, g: 256, t: 256 });
  assert.equal(m4.bins[1]?.counts.lengthBp, 100);
  assert.equal(totalOf([m4]).lengthBp, seq.length);
});

test('buildMergedTile agg=1 is identity and rejects non-natural agg', () => {
  const seq = 'ACGT'.repeat(64);
  const base = buildBaseBins('dr1', 'rec1', seq, seq.length);
  const m1 = buildMergedTile(base, 1);
  assert.equal(m1.bins.length, 1);
  const counts = m1.bins[0]?.counts;
  assert.deepEqual(counts && { a: counts.a, c: counts.c, g: counts.g, t: counts.t }, { a: 64, c: 64, g: 64, t: 64 });
  assert.throws(
    () => buildMergedTile(base, 0),
    (error: unknown) => error instanceof InputError && error.code === 'INVALID_RANGE',
  );
  assert.throws(
    () => buildMergedTile(base, 2),
    (error: unknown) => error instanceof InputError && error.code === 'INVALID_RANGE',
  );
});

test('tiles page at 256 bins with global coordinates and sequential tileIndex', () => {
  const lengthBp = BASE_BIN_BP * 600;
  const seq = 'A'.repeat(lengthBp);
  const level0 = buildLevelTiles('dr1', 'rec1', seq, lengthBp, 0);
  assert.equal(level0.length, 3); // 600 bins -> 256 + 256 + 88
  assert.deepEqual(level0.map((tile) => tile.tileIndex), [0, 1, 2]);
  assert.deepEqual(level0.map((tile) => tile.bins.length), [256, 256, 88]);
  assert.equal(level0[0]?.bins[0]?.start, 0);
  assert.equal(level0[1]?.bins[0]?.start, 256 * BASE_BIN_BP);
  assert.equal(level0[2]?.bins.at(-1)?.end, lengthBp);
  for (const tile of level0) assert.ok(tile.bins.length <= TILE_MAX_BINS);
});

test('every level totals the same counts as the whole sequence, including all-N', () => {
  const lengthBp = 4361;
  const seq = 'ACGT'.repeat(900) + 'N'.repeat(4361 - 3600);
  const tiles = buildTilesHierarchy('dr1', 'rec1', seq, lengthBp);
  assert.deepEqual([...new Set(tiles.map((tile) => tile.level))], [0, 1, 2, 3]);
  const reference = totalOf(tiles.filter((tile) => tile.level === 0));
  assert.equal(reference.lengthBp, lengthBp);
  assert.equal(reference.a + reference.c + reference.g + reference.t, 3600);
  assert.equal(reference.ambiguous, 761);
  for (const tile of tiles) {
    assert.equal(tile.bins.length <= TILE_MAX_BINS, true);
    for (const bin of tile.bins) {
      assert.equal(bin.counts.lengthBp, bin.end - bin.start);
      assert.ok(bin.start < lengthBp, 'no bin starts at or beyond N');
    }
  }

  const allN = buildTilesHierarchy('dr1', 'allN', 'N'.repeat(300), 300);
  assert.deepEqual([...new Set(allN.map((tile) => tile.level))], [0, 1]);
  const allNTotal = totalOf(allN.filter((tile) => tile.level === 0));
  assert.equal(allNTotal.ambiguous, 300);
  assert.equal(allNTotal.a + allNTotal.c + allNTotal.g + allNTotal.t, 0);
});

test('chunkTiles keeps level:tileIndex unique across levels', () => {
  const seq = 'A'.repeat(256 * 600);
  const chunks = chunkTiles(buildTilesHierarchy('dr1', 'rec1', seq, seq.length));
  const keys = chunks.map((tile) => tile.level + ':' + tile.tileIndex);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(chunks.filter((tile) => tile.level === 0).length, 3);
  for (const tile of chunks) assert.ok(tile.bins.length <= 256);
});

test('buildBaseBins rejects a reference shorter than lengthBp', () => {
  assert.throws(
    () => buildBaseBins('dr1', 'rec1', 'ACGT', 100),
    (error: unknown) => error instanceof InputError && error.code === 'INVALID_RANGE',
  );
});
