import { test } from 'vitest';
import assert from 'node:assert/strict';
import { buildSequenceIndex, extractBlocks, BLOCK_SIZE_BP } from '../src/sequence-index.ts';
import { InputError } from '../src/errors.ts';

test('sequence index: 64KiB block layout', () => {
  const idx = buildSequenceIndex(3 * BLOCK_SIZE_BP + 10);
  assert.equal(idx.blockSizeBp, BLOCK_SIZE_BP);
  assert.equal(idx.blockCount, 4);
  // A small interior range crosses at most two blocks.
  const interior = idx.blocksFor(BLOCK_SIZE_BP + 100, BLOCK_SIZE_BP + 197);
  assert.deepEqual(interior.map((b) => b.blockIndex), [1]);
  assert.equal(interior[0]?.length, BLOCK_SIZE_BP);
});

test('sequence index: range crossing block boundary returns both blocks', () => {
  const idx = buildSequenceIndex(BLOCK_SIZE_BP + 200);
  const blocks = idx.blocksFor(BLOCK_SIZE_BP - 5, BLOCK_SIZE_BP + 5);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]?.blockIndex, 0);
  assert.equal(blocks[0]?.interval.end, BLOCK_SIZE_BP);
  assert.equal(blocks[1]?.blockIndex, 1);
  assert.equal(blocks[1]?.interval.start, BLOCK_SIZE_BP);
});

test('sequence index: empty range returns no blocks', () => {
  const idx = buildSequenceIndex(1000);
  assert.deepEqual(idx.blocksFor(0, 0), []);
});

test('sequence index: out-of-bounds range rejected', () => {
  const idx = buildSequenceIndex(1000);
  assert.throws(
    () => idx.blocksFor(500, 2000),
    (e: unknown) => e instanceof InputError && e.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => idx.blocksFor(-1, 5),
    (e: unknown) => e instanceof InputError && e.code === 'OUT_OF_BOUNDS',
  );
});

test('sequence index: extractBlocks returns the covering block, not the sub-slice', () => {
  // Block-based access serves whole covering blocks; for a small record the
  // single block covers the entire [0,300) record.
  const ref = 'A'.repeat(100) + 'C'.repeat(100) + 'G'.repeat(100);
  const idx = buildSequenceIndex(300);
  const blocks = idx.blocksFor(120, 260);
  assert.equal(blocks.length, 1);
  // extractBlocks reflects the full covering block contents.
  assert.equal(extractBlocks(ref, blocks), ref);
});
