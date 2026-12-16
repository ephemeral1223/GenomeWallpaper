/**
 * Statistics tiles: fixed 256bp bins with ×4 level aggregation.
 *
 * Per `docs/architecture.md` and `docs/interface-contracts.md`:
 *   - the base bin is 256bp; each level `n` has binSizeBp = 256 * 4^n.
 *   - a tile carries at most 256 consecutive bins; the first bin of a tile is
 *     global bin `tileIndex * 256`, so `start = index * binSizeBp` and
 *     `end = min(N, start + binSizeBp)`. No bin starts at or beyond N.
 *   - the last bin of a record keeps its real covered length, never a padded
 *     256bp; a record shorter than one bin has exactly one partial bin.
 *   - the level hierarchy stops at the smallest level whose single bin covers
 *     the whole record, so a 20Mb record is reachable (level 3 would stop at
 *     16,384bp bins).
 *   - higher levels merge integer base counts (never average percentages).
 *
 * This module is pure: it never touches the DOM or the filesystem.
 */

import type { BaseCounts, StatisticsTile } from './types.ts';
import { countBases, mergeBaseCounts } from './statistics.ts';
import { InputError } from './errors.ts';

/** Base bin width in bp (level 0). */
export const BASE_BIN_BP = 256;
/** Aggregation factor between levels. */
export const TILE_AGGREGATION = 4;
/** Bins per tile (contract: at most 256). */
export const TILE_MAX_BINS = 256;

export type TileBin = StatisticsTile['bins'][number];

/** The level-prefixed bin size, or null when the level is not a safe integer level. */
export function tileBinSizeBp(level: number): number | null {
  if (!Number.isSafeInteger(level) || level < 0) {
    return null;
  }
  const size = BASE_BIN_BP * Math.pow(TILE_AGGREGATION, level);
  return Number.isSafeInteger(size) ? size : null;
}

/**
 * Smallest level whose one bin covers `lengthBp` (contract: the level cap).
 * A record of 0..256bp needs level 0 only; 20,000,000bp needs level 9.
 */
export function maxTileLevel(lengthBp: number): number {
  if (!Number.isSafeInteger(lengthBp) || lengthBp <= BASE_BIN_BP) {
    return 0;
  }
  let level = 0;
  while ((tileBinSizeBp(level) ?? Number.MAX_SAFE_INTEGER) < lengthBp) {
    level += 1;
    if (tileBinSizeBp(level) === null) return level - 1;
  }
  return level;
}

function assertRange(reference: string, lengthBp: number): void {
  if (!Number.isSafeInteger(lengthBp) || lengthBp < 0) {
    throw new InputError('INVALID_RANGE', 'lengthBp must be a non-negative safe integer');
  }
  if (reference.length < lengthBp) {
    throw new InputError('INVALID_RANGE', 'reference length is shorter than lengthBp');
  }
}

function emptyTile(
  datasetRevision: string,
  recordId: string,
  level: number,
  binSizeBp: number,
): StatisticsTile {
  return {
    schemaVersion: 1,
    datasetRevision,
    recordId,
    level,
    tileIndex: 0,
    binSizeBp,
    bins: [],
  };
}

/**
 * Level-0 bins over the whole record, one bin per 256bp grid cell. The final
 * bin is clamped to the record length ("last bin keeps its real length").
 */
export function buildBaseBins(
  datasetRevision: string,
  recordId: string,
  reference: string,
  lengthBp: number,
): StatisticsTile {
  assertRange(reference, lengthBp);
  const binSize = BASE_BIN_BP;
  const tile = emptyTile(datasetRevision, recordId, 0, binSize);
  for (let start = 0; start < lengthBp; start += binSize) {
    const end = Math.min(lengthBp, start + binSize);
    tile.bins.push({ start, end, counts: countBases(reference.slice(start, end)) });
  }
  return tile;
}

/** Merge consecutive bins `agg` at a time, adding integer counts. */
function mergeBins(bins: readonly TileBin[], agg: number): TileBin[] {
  const out: TileBin[] = [];
  for (let i = 0; i < bins.length; i += agg) {
    const group = bins.slice(i, i + agg);
    const first = group[0];
    const last = group[group.length - 1];
    if (!first || !last) continue;
    out.push({
      start: first.start,
      end: last.end,
      counts: mergeBaseCounts(group.map((bin) => bin.counts)),
    });
  }
  return out;
}

/**
 * Merge a level-0 tile into a coarser, single-tile view of `agg` bins per
 * output bin. `agg` must be a power of 4. Whole-record callers should use
 * `buildTilesHierarchy`, which also splits each level into ≤256-bin tiles.
 */
export function buildMergedTile(baseTile: StatisticsTile, agg: number): StatisticsTile {
  if (baseTile.level !== 0) {
    throw new InputError('INVALID_RANGE', 'merge expects a level-0 tile');
  }
  if (!Number.isSafeInteger(agg) || agg < 1) {
    throw new InputError('INVALID_RANGE', 'aggregation factor must be >= 1');
  }
  const levelOffset = Math.log(agg) / Math.log(TILE_AGGREGATION);
  if (!Number.isInteger(levelOffset)) {
    throw new InputError('INVALID_RANGE', 'aggregation factor must be a power of 4');
  }
  return {
    ...emptyTile(baseTile.datasetRevision, baseTile.recordId, baseTile.level + levelOffset, baseTile.binSizeBp * agg),
    bins: mergeBins(baseTile.bins, agg),
  };
}

/** Split one level's bins into ≤`TILE_MAX_BINS`-bin tiles, numbered from 0. */
export function splitIntoTiles(tile: StatisticsTile): StatisticsTile[] {
  if (tile.bins.length === 0) return [];
  const out: StatisticsTile[] = [];
  for (let offset = 0; offset < tile.bins.length; offset += TILE_MAX_BINS) {
    out.push({
      ...tile,
      tileIndex: offset / TILE_MAX_BINS,
      bins: tile.bins.slice(offset, offset + TILE_MAX_BINS),
    });
  }
  return out;
}

/** Every bin of one level for the whole record, already split into tiles. */
export function buildLevelTiles(
  datasetRevision: string,
  recordId: string,
  reference: string,
  lengthBp: number,
  level: number,
): StatisticsTile[] {
  if (tileBinSizeBp(level) === null) {
    throw new InputError('INVALID_RANGE', `unsupported tile level ${level}`);
  }
  const base = buildBaseBins(datasetRevision, recordId, reference, lengthBp);
  const agg = Math.pow(TILE_AGGREGATION, level);
  const merged: StatisticsTile = {
    ...emptyTile(datasetRevision, recordId, level, BASE_BIN_BP * agg),
    bins: mergeBins(base.bins, agg),
  };
  return splitIntoTiles(merged);
}

/**
 * The full hierarchy: levels 0..maxTileLevel(lengthBp), each split into
 * ≤256-bin tiles. Merging integer counts keeps every level's totals equal to
 * the whole-record totals.
 */
export function buildTilesHierarchy(
  datasetRevision: string,
  recordId: string,
  reference: string,
  lengthBp: number,
): StatisticsTile[] {
  assertRange(reference, lengthBp);
  const hierarchy: StatisticsTile[] = [];
  const limit = maxTileLevel(lengthBp);
  for (let level = 0; level <= limit; level++) {
    hierarchy.push(...buildLevelTiles(datasetRevision, recordId, reference, lengthBp, level));
  }
  return hierarchy;
}
