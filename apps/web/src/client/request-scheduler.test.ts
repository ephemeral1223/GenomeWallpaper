import { test } from 'vitest';
import assert from 'node:assert/strict';
import { RequestScheduler } from './request-scheduler.ts';
import type { WorkerReply, WorkerRequest } from '../protocol.ts';

const REV = "rev-1";

function reply(request: WorkerRequest, status: WorkerReply["status"], extra: Partial<WorkerReply> = {}): WorkerReply {
  return {
    schemaVersion: 1,
    requestId: request.requestId,
    datasetRevision: request.datasetRevision,
    viewRevision: request.viewRevision,
    status,
    ...extra,
  };
}

function harness(options: { timeoutMs?: number } = {}) {
  const sent: WorkerRequest[] = [];
  const seen: WorkerReply[] = [];
  const timers: Array<() => void> = [];
  const scheduler = new RequestScheduler({
    send: (request) => sent.push(request),
    onReply: (r) => seen.push(r),
    timeoutMs: options.timeoutMs ?? 0,
    setTimer: (fn) => { timers.push(fn); return timers.length - 1; },
    clearTimer: () => {},
  });
  return { scheduler, sent, seen, timers };
}

test("progress never settles: two progress replies then success", async () => {
  const h = harness();
  const pending = h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 3 });
  assert.equal(h.scheduler.pending, 1);
  const request = h.sent[0]!;
  assert.equal(request.schemaVersion, 1);
  assert.equal(request.datasetRevision, REV);
  assert.equal(request.viewRevision, 3);
  h.scheduler.receive(reply(request, "progress", { payload: { stage: "tiles", completed: 1, total: 2 } }));
  h.scheduler.receive(reply(request, "progress", { payload: { stage: "tiles", completed: 2, total: 2 } }));
  assert.equal(h.scheduler.pending, 1);
  h.scheduler.receive(reply(request, "success", { payload: { ok: true } }));
  const settled = await pending;
  assert.equal(settled.status, "success");
  assert.equal(h.scheduler.pending, 0);
  assert.equal(h.seen.length, 3);
});

test("a stale dataset reply settles as cancelled instead of resolving the call", async () => {
  const h = harness();
  const pending = h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 1 });
  const request = h.sent[0]!;
  h.scheduler.receive(reply({ ...request, datasetRevision: "rev-old" }, "success"));
  const settled = await pending;
  assert.equal(settled.status, "cancelled");
  assert.equal(settled.error?.code, "STALE_DATASET");
  assert.equal(h.scheduler.pending, 0);
});

test("the request deadline settles with REQUEST_TIMEOUT", async () => {
  const h = harness({ timeoutMs: 50 });
  const pending = h.scheduler.request("buildTiles", {}, { datasetRevision: REV, viewRevision: 1 });
  assert.equal(h.timers.length, 1);
  h.timers[0]!();
  const settled = await pending;
  assert.equal(settled.status, "error");
  assert.equal(settled.error?.code, "REQUEST_TIMEOUT");
  assert.equal(h.scheduler.pending, 0);
});

test("a transport failure settles with SEND_FAILED", async () => {
  const scheduler = new RequestScheduler({
    send: () => { throw new Error("worker gone"); },
    timeoutMs: 0,
  });
  const settled = await scheduler.request("parse", {}, { datasetRevision: REV, viewRevision: 0 });
  assert.equal(settled.status, "error");
  assert.equal(settled.error?.code, "SEND_FAILED");
  assert.equal(scheduler.pending, 0);
});

test("failAll settles every in-flight request once (worker crash)", async () => {
  const h = harness();
  const a = h.scheduler.request("parse", {}, { datasetRevision: REV, viewRevision: 0 });
  const b = h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 1 });
  assert.equal(h.scheduler.pending, 2);
  h.scheduler.failAll("WORKER_CRASHED", "worker exited");
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.error?.code, "WORKER_CRASHED");
  assert.equal(rb.error?.code, "WORKER_CRASHED");
  assert.equal(h.scheduler.pending, 0);
  // A late reply for a settled id is ignored, not re-resolved.
  h.scheduler.receive(reply(h.sent[0]!, "success"));
  assert.equal(h.scheduler.pending, 0);
});

test("invalidate cancels only the replaced dataset", async () => {
  const h = harness();
  const oldOne = h.scheduler.request("analyse", {}, { datasetRevision: "rev-old", viewRevision: 1 });
  const keep = h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 1 });
  h.scheduler.invalidate("rev-old");
  const settled = await oldOne;
  assert.equal(settled.status, "cancelled");
  assert.equal(settled.error?.code, "DATASET_REPLACED");
  assert.equal(h.scheduler.pending, 1);
  h.scheduler.receive(reply(h.sent[1]!, "success"));
  assert.equal((await keep).status, "success");
});

test("isCurrent rejects replies from a dataset the app no longer displays", () => {
  const h = harness();
  h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 5 });
  const request = h.sent[0]!;
  h.scheduler.setActiveRevision("rev-other");
  assert.equal(h.scheduler.isCurrent(reply(request, "success")), false);
  h.scheduler.setActiveRevision(REV);
  assert.equal(h.scheduler.isCurrent(reply(request, "success")), true);
  assert.equal(h.scheduler.isCurrent(reply({ ...request, viewRevision: 4 }, "success")), false);
});

test("cancel targets the in-flight request and inherits its revision", async () => {
  const h = harness();
  const pending = h.scheduler.request("buildTiles", { recordId: "r" }, { datasetRevision: REV, viewRevision: 2 });
  const targetId = h.sent[0]!.requestId;
  const cancelled = h.scheduler.cancel(targetId);
  const cancelRequest = h.sent[1]!;
  assert.equal(cancelRequest.operation, "cancel");
  assert.deepEqual(cancelRequest.payload, { targetRequestId: targetId });
  assert.equal(cancelRequest.datasetRevision, REV);
  assert.equal(cancelRequest.viewRevision, 2);
  h.scheduler.receive(reply(cancelRequest, "success", { payload: { targetRequestId: targetId, accepted: true } }));
  assert.equal((await cancelled).status, "success");
  h.scheduler.receive(reply(h.sent[0]!, "cancelled"));
  assert.equal((await pending).status, "cancelled");
});

test("a success commits the revision and never regresses it", async () => {
  const h = harness();
  const newer = h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 4 });
  h.scheduler.receive(reply(h.sent[0]!, "success"));
  await newer;
  assert.deepEqual(h.scheduler.committed(REV), { datasetRevision: REV, viewRevision: 4 });
  const older = h.scheduler.request("analyse", {}, { datasetRevision: REV, viewRevision: 2 });
  h.scheduler.receive(reply(h.sent[1]!, "success"));
  await older;
  assert.deepEqual(h.scheduler.committed(REV), { datasetRevision: REV, viewRevision: 4 });
});

test('superseded query progress and success never reach the HUD listener', async () => {
  const h = harness();
  const a = h.scheduler.request('queryWindow', { state: { recordId: 'a' }, analysisRevision: 'a1' }, { datasetRevision: REV, viewRevision: 5 });
  const b = h.scheduler.request('queryWindow', { state: { recordId: 'b' }, analysisRevision: 'a2' }, { datasetRevision: REV, viewRevision: 5 });
  h.scheduler.receive(reply(h.sent[0]!, 'progress'));
  h.scheduler.receive(reply(h.sent[0]!, 'success'));
  assert.equal((await a).status, 'cancelled');
  assert.equal(h.seen.length, 0);
  h.scheduler.receive(reply(h.sent[1]!, 'success', { payload: { state: { datasetRevision: REV, viewRevision: 5, recordId: 'b' } } }));
  assert.equal((await b).status, 'success');
  assert.equal(h.seen.length, 1);
});

test('a current envelope with the wrong record snapshot is rejected before notification', async () => {
  const h = harness();
  const pending = h.scheduler.request('queryWindow', { state: { recordId: 'a' } }, { datasetRevision: REV, viewRevision: 2 });
  h.scheduler.receive(reply(h.sent[0]!, 'success', { payload: { state: { datasetRevision: REV, viewRevision: 2, recordId: 'wrong' } } }));
  assert.equal((await pending).error?.code, 'SNAPSHOT_IDENTITY_MISMATCH');
  assert.equal(h.seen.length, 0);
});
