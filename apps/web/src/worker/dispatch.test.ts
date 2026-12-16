import { test } from 'vitest';
import assert from 'node:assert/strict';
import { CancellationRegistry, handleWorkerRequest } from './dispatch.ts';
import type { WorkerHandlers } from './dispatch.ts';
import type { WorkerReply, WorkerRequest } from '../protocol.ts';

function makeRequest(operation: WorkerRequest['operation'], requestId = 7, payload: unknown = {}): WorkerRequest {
  return {
    schemaVersion: 1,
    requestId,
    datasetRevision: 'dr1',
    viewRevision: 2,
    operation,
    payload,
  };
}

async function run(
  request: WorkerRequest,
  handlers: WorkerHandlers,
  registry?: CancellationRegistry,
): Promise<WorkerReply[]> {
  const out: WorkerReply[] = [];
  await handleWorkerRequest(request, handlers, (r) => out.push(r), registry);
  return out;
}

/** Handlers with inert defaults; tests override only what they exercise. */
function handlers(overrides: Partial<WorkerHandlers> = {}): WorkerHandlers {
  return {
    async *parse() {},
    async *analyse() {},
    async *queryWindow() {},
    async *buildTiles() {},
    ...overrides,
  };
}

test('parse streams progress then success with the envelope filled in', async () => {
  const out = await run(
    makeRequest('parse'),
    handlers({
      async *parse() {
        yield { status: 'progress', payload: { stage: 'reading', completed: 1, total: 3 } };
        yield { status: 'success', payload: { ok: true } };
      },
    }),
  );
  assert.equal(out.length, 2);
  assert.equal(out[0]?.status, 'progress');
  assert.equal(out[1]?.status, 'success');
  assert.equal(out[0]?.requestId, 7);
  assert.equal(out[0]?.datasetRevision, 'dr1');
});

test('handler throw becomes a single error reply', async () => {
  const out = await run(
    makeRequest('parse'),
    handlers({
      async *parse() {
        throw new Error('boom');
      },
    }),
  );
  assert.equal(out.length, 1);
  assert.equal(out[0]?.status, 'error');
  assert.equal(out[0]?.error?.code, 'WORKER_INTERNAL');
});

test('cancel accepts an active target and reports accepted:true with its own requestId', async () => {
  const registry = new CancellationRegistry();
  registry.begin(3);
  const out = await run(makeRequest('cancel', 9, { targetRequestId: 3 }), handlers(), registry);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.status, 'success');
  assert.equal(out[0]?.requestId, 9);
  assert.deepEqual(out[0]?.payload, { targetRequestId: 3, accepted: true });
  assert.equal(registry.isCancelled(3), true);
});

test('cancel of a settled target is accepted:false and changes nothing', async () => {
  const registry = new CancellationRegistry();
  const out = await run(makeRequest('cancel', 9, { targetRequestId: 42 }), handlers(), registry);
  assert.deepEqual(out[0]?.payload, { targetRequestId: 42, accepted: false });
  assert.equal(registry.isCancelled(42), false);
});

test('a cancelled target ends as cancelled instead of emitting a late success', async () => {
  const registry = new CancellationRegistry();
  const out: WorkerReply[] = [];
  let release: (() => void) | null = null;
  const parked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = handleWorkerRequest(
    makeRequest('buildTiles', 5, { recordId: 'r' }),
    handlers({
      async *buildTiles(_payload, context) {
        yield { status: 'progress', payload: { stage: 'tiles', completed: 1, total: 2 } };
        await parked;
        yield { status: 'success', payload: { recordId: 'r', tiles: [] } };
        void context.isCancelled();
      },
    }),
    (reply) => out.push(reply),
    registry,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(out.map((r) => r.status), ['progress']);
  const cancelOut = await run(makeRequest('cancel', 6, { targetRequestId: 5 }), handlers(), registry);
  assert.deepEqual(cancelOut[0]?.payload, { targetRequestId: 5, accepted: true });
  release!();
  await pending;
  assert.deepEqual(out.map((r) => r.status), ['progress', 'cancelled']);
  assert.equal(registry.size, 0);
});

test('unknown operation yields error reply', async () => {
  const out = await run(makeRequest('bogus' as WorkerRequest['operation']), handlers());
  assert.equal(out[0]?.status, 'error');
  assert.equal(out[0]?.error?.code, 'UNSUPPORTED_OPERATION');
});
