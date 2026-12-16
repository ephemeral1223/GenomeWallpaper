import { test } from 'vitest';
import assert from 'node:assert/strict';
import { InMemoryStore } from './in-memory.ts';
import type { CommitDataset, SequenceBlockEntry } from './types.ts';

function makeDataset(recordId: string, length: number, featureCount = 0, datasetId = 'ds1') {
  const features = Array.from({ length: featureCount }, (_, i) => ({ id: `f${i}` }));
  return {
    schemaVersion: 1 as const,
    datasetId,
    records: [{ summary: { id: recordId, lengthBp: length }, features } as unknown as Record<string, unknown>],
  };
}

test('InMemoryStore commit + readDataset roundtrip', async () => {
  const s = new InMemoryStore();
  const ds = makeDataset('rec1', 300) as unknown as Parameters<InMemoryStore['commitDataset']>[0]['parsed'];
  await s.commitDataset({
    datasetId: 'ds1',
    datasetRevision: 'rev1',
    parsed: ds,
    blocks: [],
    blocksMeta: [],
  });
  const read = await s.readDataset('ds1');
  assert.ok(read);
  assert.equal(read.records[0]?.summary?.id, 'rec1');
});

test('InMemoryStore blocks roundtrip + span query', async () => {
  const s = new InMemoryStore();
  const blocks: SequenceBlockEntry[] = [
    { recordId: 'rec1', blockIndex: 0, start: 0, end: 10, data: new Uint8Array(10) },
    { recordId: 'rec1', blockIndex: 1, start: 10, end: 70000, data: new Uint8Array(20) },
  ];
  const ds = makeDataset('rec1', 70000) as unknown as Parameters<InMemoryStore['commitDataset']>[0]['parsed'];
  await s.commitDataset({
    datasetId: 'ds1',
    datasetRevision: 'rev1',
    parsed: ds,
    blocks,
    blocksMeta: [{ recordId: 'rec1', lengthBp: 70000, blockSizeBp: 2, blockCount: 2, featureCount: 0 }],
  });
  assert.equal((await s.readBlock('ds1', 'rec1', 0))?.end, 10);
  const span = await s.readBlocks('ds1', 'rec1', 5, 20);
  assert.equal(span.length, 2); // both blocks overlap [5,20)
});

test('InMemoryStore commit atomically replaces a prior dataset', async () => {
  const s = new InMemoryStore();
  const rev1 = makeDataset('rec1', 100) as unknown as Parameters<InMemoryStore['commitDataset']>[0]['parsed'];
  await s.commitDataset({ datasetId: 'ds1', datasetRevision: 'r1', parsed: rev1, blocks: [], blocksMeta: [] });
  const rev2 = makeDataset('rec2', 200) as unknown as Parameters<InMemoryStore['commitDataset']>[0]['parsed'];
  await s.commitDataset({ datasetId: 'ds1', datasetRevision: 'r2', parsed: rev2, blocks: [], blocksMeta: [] });
  const read = await s.readDataset('ds1');
  assert.equal(read?.records[0]?.summary?.id, 'rec2');
  const st = await s.stats();
  assert.equal(st.datasets, 1);
  assert.deepEqual(await s.readActiveDataset(), { datasetId: 'ds1', datasetRevision: 'r2' });
});

test('InMemoryStore feature paging', async () => {
  const s = new InMemoryStore();
  const ds = makeDataset('rec1', 100, 30) as unknown as Parameters<InMemoryStore['commitDataset']>[0]['parsed'];
  await s.commitDataset({ datasetId: 'ds1', datasetRevision: 'r1', parsed: ds, blocks: [], blocksMeta: [] });
  const page = await s.readFeatures('ds1', 'rec1', 10, 5);
  assert.ok(page);
  assert.equal(page.total, 30);
  assert.equal(page.offset, 10);
  assert.equal(page.items.length, 5);
});
