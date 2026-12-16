import { test } from 'vitest';
import assert from 'node:assert/strict';
import { WorkerClient } from './worker-client.ts';
import { transferablesOf } from '../worker/transfer.ts';
import type { WorkerOperation, WorkerReply } from '../protocol.ts';
import { InProcessWorker } from '../../test/helpers/in-process-worker.ts';
import type { ViewSnapshot } from '@genome-wallpaper/core';
import { DEMO_GENBANK } from '../data/demo-genbank.ts';
import type { ImportResult, ParsedDataset } from '@genome-wallpaper/core';

function genbankBytes(): Uint8Array {
  return new TextEncoder().encode(DEMO_GENBANK);
}

const CTX = { datasetRevision: "rev-import-1", viewRevision: 1 };

const STATE = {
  datasetRevision: "rev-import-1",
  viewRevision: 1,
  recordId: "SYNPBR322",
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
  analysisRevision: "a1",
  enzymeCatalogVersion: "fixed-v1",
  featureOffset: 0,
  featureLimit: 200,
  restrictionOffset: 0,
  restrictionLimit: 200,
};

test("transferablesOf finds nested buffers once each", () => {
  const a = new ArrayBuffer(4);
  const b = new ArrayBuffer(8);
  const payload = { files: [{ sourceFileId: "f", displayName: "d", bytes: a }], extra: { view: new Uint8Array(b) } };
  const found = transferablesOf(payload);
  assert.equal(found.length, 2);
  assert.equal(found.includes(a), true);
  assert.equal(found.includes(b), true);
  assert.deepEqual(transferablesOf({ n: 1, s: "x", list: [null, 2] }), []);
});

test("parse transfers the source bytes and returns the whole ImportResult", async () => {
  const worker = new InProcessWorker();
  const seen: WorkerReply[] = [];
  const client = new WorkerClient(worker, { timeoutMs: 0, onReply: (r) => seen.push(r) });
  const bytes = genbankBytes();
  const buffer = bytes.buffer as ArrayBuffer;
  const reply = await client.parse([{ sourceFileId: "demo-pbr322", displayName: "pbr322-j01749.1.gb", bytes: buffer }], CTX);
  assert.equal(reply.status, "success");
  // Sending detached the main-thread buffer: the worker owns the bytes now.
  assert.equal(buffer.byteLength, 0);
  const result = reply.payload as ImportResult;
  assert.equal(result.status, "success");
  assert.equal(result.dataset?.records.length, 1);
  assert.equal(result.dataset?.records[0]?.summary.lengthBp, 4361);
  assert.equal(worker.received[0]?.operation, "parse");
  assert.equal(seen.filter((r) => r.status === "progress").length, 1);
  assert.equal(client.scheduler.pending, 0);
});

test("attachDataset hands the resident sequence over, then queryWindow works", async () => {
  const worker = new InProcessWorker();
  const client = new WorkerClient(worker, { timeoutMs: 0 });
  const parsed = (await client.parse([{ sourceFileId: "demo-pbr322", displayName: "demo.gb", bytes: genbankBytes().buffer as ArrayBuffer }], CTX))
    .payload as ImportResult;
  const dataset = parsed.dataset as ParsedDataset;
  const attach = await client.attachDataset(dataset, { ...CTX, viewRevision: 2 });
  assert.equal(attach.status, "success");
  assert.equal(worker.coordinator.attached, true);
  // The host persisted first (see task 04 ordering), so detaching here is safe.
  assert.equal(dataset.records[0]?.sequence.byteLength, 0);
  const datasetRevision = dataset.manifest.datasetRevision;
  const snapshotReply = await client.queryWindow({ ...QUERY, state: { ...STATE, datasetRevision, viewRevision: 3 } }, { datasetRevision, viewRevision: 3 });
  assert.equal(snapshotReply.status, "success");
  const snapshot = snapshotReply.payload as ViewSnapshot;
  assert.equal(snapshot.record.id, "SYNPBR322");
  assert.equal(snapshot.detailStatistics.counts.lengthBp, 56);
  assert.deepEqual(snapshot.detail.intervals, [{ start: 72, end: 128 }]);
  assert.equal(snapshot.detail.sequence.byteLength, 56);
});

test("buildTiles streams progress through the client and settles once", async () => {
  const worker = new InProcessWorker();
  const statuses: string[] = [];
  const client = new WorkerClient(worker, { timeoutMs: 0, onReply: (r) => statuses.push(r.status) });
  const parsed = (await client.parse([{ sourceFileId: "demo-pbr322", displayName: "demo.gb", bytes: genbankBytes().buffer as ArrayBuffer }], CTX))
    .payload as ImportResult;
  await client.attachDataset(parsed.dataset as ParsedDataset, { ...CTX, viewRevision: 2 });
  const reply = await client.buildTiles({ recordId: "SYNPBR322" }, { ...CTX, viewRevision: 3 });
  assert.equal(reply.status, "success");
  const result = reply.payload as { tiles: unknown[] };
  assert.ok(result.tiles.length >= 2);
  assert.ok(statuses.filter((s) => s === "progress").length >= 1);
  assert.equal(statuses.at(-1), "success");
  assert.equal(client.scheduler.pending, 0);
});

test("a worker crash settles pending requests with WORKER_CRASHED", async () => {
  const worker = new InProcessWorker();
  const client = new WorkerClient(worker, { timeoutMs: 0 });
  const pending = client.call("queryWindow" as WorkerOperation, QUERY, CTX);
  client.handleCrash("test crash");
  const reply = await pending;
  assert.equal(reply.status, "error");
  assert.equal(reply.error?.code, "WORKER_CRASHED");
  assert.equal(client.scheduler.pending, 0);
});

test("dispose terminates the worker and settles in-flight work", async () => {
  const worker = new InProcessWorker();
  const client = new WorkerClient(worker, { timeoutMs: 0 });
  const pending = client.call("queryWindow" as WorkerOperation, QUERY, CTX);
  client.dispose();
  assert.equal(worker.terminated, true);
  const reply = await pending;
  assert.equal(reply.error?.code, "WORKER_DISPOSED");
  client.dispose();
});
