// @vitest-environment node
import 'fake-indexeddb/auto';
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { buildCommit, importAndAttach, DEFAULT_BLOCK_SIZE_BP } from './dataset-session.ts';
import { InProcessWorker } from '../../test/helpers/in-process-worker.ts';
import { WorkerClient } from './worker-client.ts';
import { IndexedDBStore } from '../store/indexed-db.ts';
import { DEMO_GENBANK } from '../data/demo-genbank.ts';
import type { ParsedDataset, ViewSnapshot } from '@genome-wallpaper/core';

const CTX = { datasetRevision: 'uncommitted', viewRevision: 1 };

const STATE = {
  datasetRevision: 'uncommitted',
  viewRevision: 2,
  recordId: 'SYNPBR322',
  focusBp: 99,
  detailWindowBp: 56,
  contextWindowBp: 2048,
  selectedFeatureId: null,
  selectedRestrictionId: null,
  playing: false,
  travelBpPerSecond: 12,
};

const QUERY = {
  state: STATE,
  analysisOptions: { orfEnabled: false, orfTableId: 11 as 1 | 11, orfMinLengthNt: 90 as 90 },
  analysisRevision: 'a1',
  enzymeCatalogVersion: 'fixed-v1',
  featureOffset: 0,
  featureLimit: 200,
  restrictionOffset: 0,
  restrictionLimit: 200,
};

function demoFile(): { sourceFileId: string; displayName: string; bytes: ArrayBuffer } {
  return {
    sourceFileId: 'demo-pbr322',
    displayName: 'pbr322-j01749.1.gb',
    bytes: new TextEncoder().encode(DEMO_GENBANK).buffer as ArrayBuffer,
  };
}

function newClient(): { worker: InProcessWorker; client: WorkerClient } {
  const worker = new InProcessWorker();
  return { worker, client: new WorkerClient(worker, { timeoutMs: 0 }) };
}

test('buildCommit splits the reference into blocks and keeps the record metadata', async () => {
  const { client } = newClient();
  const reply = await client.parse([demoFile()], CTX);
  const dataset = (reply.payload as { dataset: ParsedDataset }).dataset;
  const commit = buildCommit(dataset, { blockSizeBp: 4000 });

  assert.equal(commit.datasetId, dataset.manifest.datasetId);
  assert.equal(commit.datasetRevision, dataset.manifest.datasetRevision);
  assert.deepEqual(
    commit.blocks.map((block) => [block.blockIndex, block.start, block.end, block.data.byteLength]),
    [
      [0, 0, 4000, 4000],
      [1, 4000, 4361, 361],
    ],
  );
  assert.deepEqual(commit.blocksMeta, [
    {
      recordId: 'SYNPBR322',
      lengthBp: 4361,
      blockSizeBp: 4000,
      blockCount: 2,
      featureCount: 50,
      topology: 'circular',
    },
  ]);
  assert.equal(DEFAULT_BLOCK_SIZE_BP, 64 * 1024);

  dataset.records[0]!.summary.lengthBp = 4360;
  assert.throws(() => buildCommit(dataset, { blockSizeBp: 4000 }), /declares 4360 bp/);
});

test('importAndAttach commits first, then hands the dataset to the worker', async () => {
  const { worker, client } = newClient();
  const store = new IndexedDBStore({ dbName: `session-test-${Date.now()}` });
  const result = await importAndAttach(store, client, [demoFile()], CTX, { blockSizeBp: 4000 });

  assert.equal(result.status, 'success');
  assert.equal(result.committed, true);
  assert.equal(result.attached, true);
  assert.equal(result.errorCode, null);
  assert.ok(result.dataset);
  const datasetId = result.dataset.manifest.datasetId;
  const datasetRevision = result.dataset.manifest.datasetRevision;

  const active = await store.readActiveDataset();
  assert.deepEqual(active, { datasetId, datasetRevision });

  const stored = await store.readDataset(datasetId);
  assert.equal(stored?.records[0]?.summary.lengthBp, 4361);
  assert.equal(stored?.records[0]?.sequence.byteLength, 4361);
  assert.equal(stored?.records[0]?.features.length, 50);
  assert.equal((await store.readBlocksMeta(datasetId, 'SYNPBR322'))?.blockCount, 2);
  assert.deepEqual(await store.stats(), { datasets: 1, records: 1, blocks: 2 });

  // parse carried the buffers away; attach carried the parsed dataset away.
  assert.deepEqual(
    worker.received.map((request) => request.operation),
    ['parse', 'analyse'],
  );
  const attachPayload = worker.received[1]?.payload as { kind: string };
  assert.equal(attachPayload.kind, 'attachDataset');
  assert.equal(worker.coordinator.attached, true);

  const snapshotReply = await client.queryWindow({ ...QUERY, state: { ...STATE, datasetRevision, viewRevision: 3 } }, { datasetRevision, viewRevision: 3 });
  assert.equal(snapshotReply.status, 'success');
  const snapshot = snapshotReply.payload as ViewSnapshot;
  assert.equal(snapshot.detailStatistics.counts.lengthBp, 56);
  assert.deepEqual(snapshot.detail.intervals, [{ start: 72, end: 128 }]);

  store.close();
});

test('a failed commit keeps the old active pointer and never attaches', async () => {
  const { worker, client } = newClient();
  const store = new IndexedDBStore({ factory: null });
  const result = await importAndAttach(store, client, [demoFile()], CTX);

  assert.equal(result.status, 'error');
  assert.equal(result.committed, false);
  assert.equal(result.attached, false);
  assert.equal(result.errorCode, 'INDEXEDDB_UNAVAILABLE');
  assert.equal(worker.coordinator.attached, false);

  const query = await client.queryWindow(QUERY, { datasetRevision: 'rev-import-1', viewRevision: 3 });
  assert.equal(query.status, 'error');
  assert.equal(query.error?.code, 'UNKNOWN_RECORD');
});

test('a rejected parse writes nothing and reports its diagnostics', async () => {
  const { worker, client } = newClient();
  const store = new IndexedDBStore({ dbName: `session-test-reject-${Date.now()}` });
  const bad = {
    sourceFileId: 'bad',
    displayName: 'bad.fasta',
    bytes: new TextEncoder().encode('>r\nACGTU\n').buffer as ArrayBuffer,
  };
  const result = await importAndAttach(store, client, [bad], CTX);

  assert.equal(result.status, 'error');
  assert.equal(result.committed, false);
  assert.equal(result.attached, false);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.severity === 'error'));
  assert.deepEqual(await store.readActiveDataset(), null);
  assert.deepEqual(await store.stats(), { datasets: 0, records: 0, blocks: 0 });
  assert.equal(worker.coordinator.attached, false);
  store.close();
});
