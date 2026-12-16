// @vitest-environment node
import 'fake-indexeddb/auto';
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { IndexedDBStore, StoreError } from './indexed-db.ts';
import type { CommitDataset, RecordBlocks, SequenceBlockEntry } from './types.ts';
import type {
  DatasetManifest,
  Feature,
  ParsedDataset,
  ParsedRecord,
  StatisticsTile,
} from '@genome-wallpaper/core';

let dbCounter = 0;

function nextStore(): IndexedDBStore {
  dbCounter += 1;
  return new IndexedDBStore({ dbName: `store-test-${Date.now()}-${dbCounter}` });
}

function feature(id: string, recordId: string, start: number, end: number): Feature {
  return {
    id,
    recordId,
    type: 'CDS',
    label: id,
    parentIds: [],
    location: { kind: 'range', start, end, startFuzz: 'exact', endFuzz: 'exact' },
    rawLocation: null,
    parts: [
      {
        start,
        end,
        sourcePartId: null,
        strand: '+',
        phase: null,
        partialStart: false,
        partialEnd: false,
      },
    ],
    sourceParts: [],
    biologicalPartOrder: null,
    strand: '+',
    qualifiers: {},
    evidence: 'imported',
    sourceFileIds: ['src-1'],
    extractionStatus: 'exact',
    diagnosticCodes: [],
  };
}

function manifest(datasetId: string, revision: string, lengthBp: number, title: string): DatasetManifest {
  return {
    schemaVersion: 1,
    datasetId,
    datasetRevision: revision,
    createdAtUtc: '2026-11-01T00:00:00.000Z',
    title,
    sourceFiles: [
      { id: 'src-1', displayName: 'demo.gb', format: 'genbank', byteLength: 10, sha256: 'a'.repeat(64) },
    ],
    records: [
      {
        id: 'rec',
        name: 'rec',
        accession: null,
        lengthBp,
        molecule: 'DNA',
        topology: 'circular',
        topologySource: 'imported',
        strandedness: 'double',
        annotationStatus: 'provided',
        sourceFileIds: ['src-1'],
      },
    ],
    importerVersion: '0.2.0',
    algorithmVersions: {},
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: true, statisticsTiles: false, navigationState: false },
  };
}

function sequence(lengthBp: number): Uint8Array {
  return Uint8Array.from({ length: lengthBp }, (_unused, index) => 65 + (index % 4));
}

function makeCommit(input: {
  datasetId: string;
  revision: string;
  title: string;
  lengthBp: number;
  blockSizeBp: number;
  featureCount: number;
}): CommitDataset {
  const bytes = sequence(input.lengthBp);
  const blocks: SequenceBlockEntry[] = [];
  for (let start = 0; start < input.lengthBp; start += input.blockSizeBp) {
    const end = Math.min(input.lengthBp, start + input.blockSizeBp);
    blocks.push({
      recordId: 'rec',
      blockIndex: blocks.length,
      start,
      end,
      data: bytes.subarray(start, end).slice(),
    });
  }
  const meta: RecordBlocks = {
    recordId: 'rec',
    lengthBp: input.lengthBp,
    blockSizeBp: input.blockSizeBp,
    blockCount: blocks.length,
    featureCount: input.featureCount,
    topology: 'circular',
  };
  const features = Array.from({ length: input.featureCount }, (_unused, index) =>
    feature(`f${index + 1}`, 'rec', index * 10, index * 10 + 5),
  );
  const record: ParsedRecord = {
    summary: manifest(input.datasetId, input.revision, input.lengthBp, input.title).records[0]!,
    sequence: bytes,
    features,
    rawMetadata: { DEFINITION: [input.title] },
  };
  const parsed: ParsedDataset = {
    manifest: manifest(input.datasetId, input.revision, input.lengthBp, input.title),
    records: [record],
    diagnostics: [],
  };
  return { datasetId: input.datasetId, datasetRevision: input.revision, parsed, blocks, blocksMeta: [meta] };
}

function tile(level: number, tileIndex: number, a: number): StatisticsTile {
  return {
    schemaVersion: 1,
    datasetRevision: 'rev-1',
    recordId: 'rec',
    level,
    tileIndex,
    binSizeBp: 256 * 4 ** level,
    bins: [
      {
        start: tileIndex * 256 * 4 ** level,
        end: tileIndex * 256 * 4 ** level + 1,
        counts: { lengthBp: 256, a, c: 0, g: 0, t: 0, ambiguous: 0 },
      },
    ],
  };
}

test('commitDataset persists the dataset, its blocks and its features', async () => {
  const store = nextStore();
  const commit = makeCommit({
    datasetId: 'ds-1',
    revision: 'rev-1',
    title: 'first',
    lengthBp: 200,
    blockSizeBp: 64,
    featureCount: 2,
  });
  await store.commitDataset(commit);

  const dataset = await store.readDataset('ds-1');
  assert.ok(dataset);
  assert.equal(dataset.manifest.datasetRevision, 'rev-1');
  assert.equal(dataset.manifest.title, 'first');
  assert.equal(dataset.records[0]?.summary.lengthBp, 200);
  assert.deepEqual([...(dataset.records[0]?.sequence ?? [])], [...sequence(200)]);
  assert.equal(dataset.records[0]?.features.length, 2);
  assert.deepEqual(dataset.records[0]?.rawMetadata, { DEFINITION: ['first'] });

  const meta = await store.readBlocksMeta('ds-1', 'rec');
  assert.equal(meta?.blockCount, 4);
  assert.equal(meta?.blockSizeBp, 64);
  assert.equal(meta?.topology, 'circular');

  const blocks = await store.readBlocks('ds-1', 'rec', 50, 130);
  assert.deepEqual(blocks.map((block) => block.blockIndex), [0, 1, 2]);
  assert.equal(blocks[0]?.data.byteLength, 64);
  assert.equal((await store.readBlock('ds-1', 'rec', 3))?.end, 200);
  assert.equal(await store.readBlock('ds-1', 'rec', 4), null);

  const page = await store.readFeatures('ds-1', 'rec', 0, 10);
  assert.equal(page?.total, 2);
  assert.equal(page?.items.length, 2);
  assert.equal(page?.datasetRevision, 'rev-1');

  assert.deepEqual(await store.stats(), { datasets: 1, records: 1, blocks: 4 });
  assert.deepEqual(await store.readActiveDataset(), { datasetId: 'ds-1', datasetRevision: 'rev-1' });
  store.close();
});

test('a second commit atomically replaces blocks, features and metadata', async () => {
  const store = nextStore();
  await store.commitDataset(
    makeCommit({ datasetId: 'ds-1', revision: 'rev-1', title: 'first', lengthBp: 200, blockSizeBp: 64, featureCount: 2 }),
  );
  await store.commitDataset(
    makeCommit({ datasetId: 'ds-1', revision: 'rev-2', title: 'second', lengthBp: 130, blockSizeBp: 64, featureCount: 1 }),
  );

  const dataset = await store.readDataset('ds-1');
  assert.equal(dataset?.manifest.datasetRevision, 'rev-2');
  assert.equal(dataset?.manifest.title, 'second');
  assert.equal(dataset?.records[0]?.summary.lengthBp, 130);
  assert.deepEqual([...(dataset?.records[0]?.sequence ?? [])], [...sequence(130)]);
  assert.equal(dataset?.records[0]?.features.length, 1);

  assert.equal((await store.readBlocksMeta('ds-1', 'rec'))?.blockCount, 3);
  assert.equal(await store.readBlock('ds-1', 'rec', 3), null);
  assert.equal((await store.readFeatures('ds-1', 'rec', 0, 10))?.total, 1);
  assert.deepEqual(await store.stats(), { datasets: 1, records: 1, blocks: 3 });
  assert.deepEqual(await store.readActiveDataset(), { datasetId: 'ds-1', datasetRevision: 'rev-2' });
  store.close();
});

test('a failing commit keeps the previously committed dataset intact', async () => {
  const store = nextStore();
  await store.commitDataset(
    makeCommit({ datasetId: 'ds-1', revision: 'rev-1', title: 'first', lengthBp: 200, blockSizeBp: 64, featureCount: 2 }),
  );
  const broken = makeCommit({
    datasetId: 'ds-1',
    revision: 'rev-broken',
    title: 'broken',
    lengthBp: 100,
    blockSizeBp: 64,
    featureCount: 1,
  });
  // Not structured-cloneable: the put throws and the whole transaction aborts.
  (broken.blocks[0] as unknown as { data: unknown }).data = () => 'nope';

  await assert.rejects(store.commitDataset(broken), (error: unknown) => {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, 'INDEXEDDB_TRANSACTION_FAILED');
    return true;
  });

  const dataset = await store.readDataset('ds-1');
  assert.equal(dataset?.manifest.datasetRevision, 'rev-1');
  assert.deepEqual([...(dataset?.records[0]?.sequence ?? [])], [...sequence(200)]);
  assert.equal((await store.readFeatures('ds-1', 'rec', 0, 10))?.total, 2);
  assert.deepEqual(await store.stats(), { datasets: 1, records: 1, blocks: 4 });
  // The pointer still names the committed dataset, not the failed one.
  assert.deepEqual(await store.readActiveDataset(), { datasetId: 'ds-1', datasetRevision: 'rev-1' });
  store.close();
});

test('readFeatures pages through the stored features', async () => {
  const store = nextStore();
  await store.commitDataset(
    makeCommit({ datasetId: 'ds-1', revision: 'rev-1', title: 'paged', lengthBp: 100, blockSizeBp: 64, featureCount: 5 }),
  );
  const page = await store.readFeatures('ds-1', 'rec', 1, 2);
  assert.deepEqual(page?.items.map((item) => item.id), ['f2', 'f3']);
  assert.equal(page?.total, 5);
  assert.equal(page?.offset, 1);
  assert.equal(page?.limit, 2);
  assert.deepEqual((await store.readFeatures('ds-1', 'rec', 99, 2))?.items, []);
  assert.equal(await store.readFeatures('ds-1', 'missing', 0, 2), null);
  store.close();
});

test('writeTiles replaces the same level/tileIndex and keeps other tiles', async () => {
  const store = nextStore();
  await store.writeTiles('ds-1', 'rec', [tile(0, 0, 5)]);
  await store.writeTiles('ds-1', 'rec', [tile(0, 0, 9), tile(1, 0, 7)]);

  const tiles = await store.readTiles('ds-1', 'rec');
  assert.deepEqual(
    tiles.map((entry) => [entry.level, entry.tileIndex, entry.bins[0]?.counts.a]),
    [
      [0, 0, 9],
      [1, 0, 7],
    ],
  );
  assert.deepEqual(await store.readTiles('ds-2', 'rec'), []);
  store.close();
});

test('missing datasets read as null or empty, never as fabricated data', async () => {
  const store = nextStore();
  assert.equal(await store.readDataset('ds-none'), null);
  assert.equal(await store.readBlock('ds-none', 'rec', 0), null);
  assert.deepEqual(await store.readBlocks('ds-none', 'rec', 0, 100), []);
  assert.equal(await store.readBlocksMeta('ds-none', 'rec'), null);
  assert.equal(await store.readFeatures('ds-none', 'rec', 0, 10), null);
  assert.deepEqual(await store.readTiles('ds-none', 'rec'), []);
  assert.deepEqual(await store.stats(), { datasets: 0, records: 0, blocks: 0 });
  assert.equal(await store.readActiveDataset(), null);
  store.close();
});

test('without a factory the store fails explicitly instead of faking persistence', async () => {
  const store = new IndexedDBStore({ factory: null });
  const commit = makeCommit({
    datasetId: 'ds-1',
    revision: 'rev-1',
    title: 'first',
    lengthBp: 10,
    blockSizeBp: 64,
    featureCount: 0,
  });
  await assert.rejects(store.commitDataset(commit), (error: unknown) => {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, 'INDEXEDDB_UNAVAILABLE');
    return true;
  });
  await assert.rejects(store.readActiveDataset(), (error: unknown) => {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, 'INDEXEDDB_UNAVAILABLE');
    return true;
  });
  await assert.rejects(store.readDataset('ds-1'), (error: unknown) => {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, 'INDEXEDDB_UNAVAILABLE');
    return true;
  });
});
