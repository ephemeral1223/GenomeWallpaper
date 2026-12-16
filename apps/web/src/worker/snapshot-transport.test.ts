import { test, expect } from 'vitest';
import { Application, type PresentedView } from '../client/application.ts';
import { WorkerClient, type WorkerLike } from '../client/worker-client.ts';
import { InProcessWorker } from '../../test/helpers/in-process-worker.ts';
import { InMemoryStore } from '../store/in-memory.ts';
import { DEMO_GENBANK } from '../data/demo-genbank.ts';
import { SnapshotDecoder, SnapshotEncoder, SnapshotWorkerTransport } from './snapshot-transport.ts';
import type { WorkerReply, WorkerRequest } from '../protocol.ts';

async function fixture(wire = false) {
  const raw = new InProcessWorker(wire);
  const app = new Application(new InMemoryStore(), () => wire ? new SnapshotWorkerTransport(raw) : raw);
  await app.import([{ sourceFileId: 'demo', displayName: 'demo.gb', bytes: new TextEncoder().encode(DEMO_GENBANK).buffer }]);
  const view = await app.view();
  return { app, raw, view };
}

test('real dispatcher roundtrip preserves complete snapshots and stable global arrays', async () => {
  const { app, view } = await fixture(true);
  const next = await app.view({ ...view.state, focusBp: 100, viewRevision: view.state.viewRevision + 1 });
  expect(next.presentation.features).toHaveLength(50);
  expect(next.presentation.features).toBe(view.presentation.features);
  expect(next.statisticsTiles).toBe(view.statisticsTiles);
  expect(next.globalAnalysis).toBe(view.globalAnalysis);
  expect(next.detail.sequence.buffer.byteLength).toBe(56);
  expect(next.presentation.focusBase.position1).toBe(101);
  expect(next.detail.sequence).not.toEqual(view.detail.sequence);
  const enabled = await app.view({ ...next.state, viewRevision: next.state.viewRevision + 1 }, { orfEnabled: true, orfTableId: 11, orfMinLengthNt: 90 }, 'orf-new');
  expect(enabled.orfs.status).toBe('ready');
  expect(enabled.orfs.value?.analysisRevision).toBe('orf-new');
  expect(enabled.presentation.features).toBe(view.presentation.features);
  app.dispose();
});

test('reattach replaces the base and retains the previously committed snapshot', async () => {
  const { app, view } = await fixture(true);
  await app.import([{ sourceFileId: 'other', displayName: 'other.fa', bytes: new TextEncoder().encode('>one\nACGTACGT\n>two\nNNNNNNNN\n').buffer }]);
  const one = await app.view();
  const two = await app.view({ recordId: app.manifest!.records[1]!.id });
  expect(one.presentation.features).toHaveLength(0);
  expect(two.presentation.recordId).not.toBe(one.presentation.recordId);
  expect(two.detail.sequence).toEqual(new Uint8Array(8).fill(78));
  const again = await app.view({ recordId: one.record.id });
  expect(again.detail.sequence).toEqual(new TextEncoder().encode('ACGTACGT'));
  expect(view.presentation.features).toHaveLength(50);
  expect(view.detail.sequence.buffer.byteLength).toBe(56);
  app.dispose();
});

class RawTransport extends EventTarget implements WorkerLike {
  requests: WorkerRequest[] = [];
  terminated = false;
  override addEventListener(type: string, listener: ((event: MessageEvent) => void) | EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void { super.addEventListener(type, listener as EventListenerOrEventListenerObject | null, options); }
  override removeEventListener(type: string, listener: ((event: MessageEvent) => void) | EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void { super.removeEventListener(type, listener as EventListenerOrEventListenerObject | null, options); }
  postMessage(message: unknown): void { this.requests.push(message as WorkerRequest); }
  deliver(message: unknown): void { this.dispatchEvent(new MessageEvent('message', { data: structuredClone(message) })); }
  terminate(): void { this.terminated = true; }
}

function reply(request: WorkerRequest, view: PresentedView): WorkerReply {
  return { schemaVersion: 1, requestId: request.requestId, datasetRevision: request.datasetRevision, viewRevision: request.viewRevision, status: 'success', payload: { ...view, state: { ...view.state, datasetRevision: request.datasetRevision, viewRevision: request.viewRevision } } };
}

test('a timed-out first reply is hydrated before filtering, so its later reference is complete', async () => {
  const { app, view } = await fixture();
  const raw = new RawTransport(), encoder = new SnapshotEncoder();
  const client = new WorkerClient(new SnapshotWorkerTransport(raw), { timeoutMs: 0 });
  const context = { datasetRevision: view.state.datasetRevision, viewRevision: 5 };
  const payload = { state: view.state, analysisRevision: 'a' };
  const expired = client.call('queryWindow', payload, context);
  client.scheduler.fail(raw.requests[0]!.requestId, 'REQUEST_TIMEOUT', 'expired');
  await expired;
  raw.deliver(encoder.encode(reply(raw.requests[0]!, view)));
  const latest = client.call('queryWindow', payload, { ...context, viewRevision: 6 });
  const packet = encoder.encode(reply(raw.requests[1]!, view));
  expect('base' in packet).toBe(false);
  raw.deliver(packet);
  const result = await latest;
  expect(result.status).toBe('success');
  expect((result.payload as PresentedView).presentation.features).toHaveLength(50);
  expect(client.scheduler.pending).toBe(0);
  client.dispose(); app.dispose();
  expect(raw.terminated).toBe(true);
});

test('missing base triggers Worker recovery and never exposes a partial snapshot', async () => {
  const { app, view } = await fixture();
  const raw = new RawTransport(), encoder = new SnapshotEncoder();
  let crashes = 0;
  const client = new WorkerClient(new SnapshotWorkerTransport(raw), { timeoutMs: 0, onCrash: () => crashes++ });
  const pending = client.call('queryWindow', { state: view.state, analysisRevision: 'a' }, { datasetRevision: view.state.datasetRevision, viewRevision: 5 });
  const first = encoder.encode(reply(raw.requests[0]!, view));
  const reference = encoder.encode(reply(raw.requests[0]!, view));
  raw.deliver(reference); // The base was deliberately lost before the decoder.
  expect((await pending).error?.code).toBe('WORKER_CRASHED');
  expect(crashes).toBe(1);
  const decoder = new SnapshotDecoder();
  expect((decoder.decode(structuredClone(first)).payload as PresentedView).record.id).toBe(view.record.id);
  decoder.clear();
  expect(() => decoder.decode(structuredClone(reference))).toThrow('BASE_MISSING');
  client.dispose(); app.dispose();
});

test('late old-dataset packets cannot replace a current snapshot or its next base', async () => {
  const { app, view } = await fixture();
  const raw = new RawTransport(), encoder = new SnapshotEncoder();
  const client = new WorkerClient(new SnapshotWorkerTransport(raw), { timeoutMs: 0 });
  const oldPending = client.call('queryWindow', { state: view.state, analysisRevision: 'a' }, { datasetRevision: view.state.datasetRevision, viewRevision: 5 });
  const next: PresentedView = { ...view, state: { ...view.state, datasetRevision: 'new-dataset' }, presentation: { ...view.presentation, datasetRevision: 'new-dataset', features: [] } };
  client.setActiveRevision('new-dataset');
  const current = client.call('queryWindow', { state: next.state, analysisRevision: 'a' }, { datasetRevision: 'new-dataset', viewRevision: 6 });
  raw.deliver(encoder.encode(reply(raw.requests[1]!, next)));
  expect(((await current).payload as PresentedView).presentation.features).toHaveLength(0);
  raw.deliver(encoder.encode(reply(raw.requests[0]!, view)));
  expect((await oldPending).status).toBe('cancelled');
  const newest = client.call('queryWindow', { state: next.state, analysisRevision: 'a' }, { datasetRevision: 'new-dataset', viewRevision: 7 });
  raw.deliver(encoder.encode(reply(raw.requests[2]!, next)));
  const payload = (await newest).payload as PresentedView;
  expect(payload.presentation.features).toHaveLength(0);
  expect(payload.state.datasetRevision).toBe('new-dataset');
  client.dispose(); app.dispose();
});
