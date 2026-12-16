/**
 * Sequence block index: a pure, immutable map from a record sequence into
 * fixed 64KiB (65536bp) blocks for chunked, addressable access.
 *
 * Rationale (`docs/architecture.md`, `docs/tasks/04-worker-index-persistence.md`):
 * sequences up to 20,000,000 bp must be queried in bounded slices; a window (
 * detail ≤128bp, context ≤65536bp) is served by reading only the covering
 * blocks rather than copying the whole record. Blocks are 0-based half-open
 * intervals; the final block may be shorter than 64KiB.
 *
 * This module is pure and stores no reference beyond construction; a caller
 * may either keep the base string (small fixture) or keep only the index and
 * fetch block bytes from persistent storage.
 */

import type { Interval } from './types.ts';
import { InputError } from './errors.ts';

/** Block size in bp. */
export const BLOCK_SIZE_BP = 65536;

export interface SequenceBlock {
  blockIndex: number;
  interval: Interval;
  /** Number of bases in this block (<= BLOCK_SIZE_BP). */
  length: number;
}

export interface SequenceIndex {
  blockSizeBp: number;
  lengthBp: number;
  blockCount: number;
  /** Covering blocks for an internal `[start,end)` range, in order. */
  blocksFor(start: number, end: number): SequenceBlock[];
}

/** Build the block layout for a record of `lengthBp` bases. */
export function buildSequenceIndex(lengthBp: number): SequenceIndex {
  if (!Number.isSafeInteger(lengthBp) || lengthBp < 0) {
    throw new InputError('INVALID_RANGE', 'lengthBp must be a non-negative safe integer');
  }
  const blockCount = Math.ceil(lengthBp / BLOCK_SIZE_BP);
  const blockStarts: number[] = [];
  for (let i = 0; i < blockCount; i++) {
    blockStarts.push(i * BLOCK_SIZE_BP);
  }
  return {
    blockSizeBp: BLOCK_SIZE_BP,
    lengthBp,
    blockCount,
    blocksFor(start: number, end: number): SequenceBlock[] {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
        throw new InputError('SAFE_INTEGER_EXCEEDED', 'range bounds must be safe integers');
      }
      if (start < 0 || end > lengthBp || end < start) {
        throw new InputError('OUT_OF_BOUNDS', `range [${start},${end}) out of [0,${lengthBp})`);
      }
      if (end === start) return [];
      const firstBlock = Math.floor(start / BLOCK_SIZE_BP);
      const lastBlock = Math.floor((end - 1) / BLOCK_SIZE_BP);
      const blocks: SequenceBlock[] = [];
      for (let b = firstBlock; b <= lastBlock; b++) {
        const bs = b * BLOCK_SIZE_BP;
        const be = Math.min(bs + BLOCK_SIZE_BP, lengthBp);
        blocks.push({ blockIndex: b, interval: { start: bs, end: be }, length: be - bs });
      }
      return blocks;
    },
  };
}

/** Extract the actual bases of a range from the record string (helper for tests/small fixtures). */
export function extractBlocks(reference: string, blocks: SequenceBlock[]): string {
  let out = '';
  for (const blk of blocks) {
    out += reference.slice(blk.interval.start, blk.interval.end);
  }
  return out;
}
