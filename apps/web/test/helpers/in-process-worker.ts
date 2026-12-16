/**
 * In-process stand-in for a real Worker. It structured-clones with the given
 * transfer list (so buffers really detach) and delivers replies asynchronously,
 * exactly like postMessage does. Node tests use it to exercise the real
 * dispatcher/coordinator through the real client.
 */
import { WorkerClient, type WorkerLike } from '../../src/client/worker-client.ts';
import { Coordinator } from '../../src/worker/coordinator.ts';
import { CancellationRegistry, handleWorkerRequest } from '../../src/worker/dispatch.ts';
import { transferablesOf } from '../../src/worker/transfer.ts';
import type { WorkerRequest, WorkerReply } from '../../src/protocol.ts';
import { SnapshotEncoder } from '../../src/worker/snapshot-transport.ts';

export class InProcessWorker implements WorkerLike {
  private listeners: Array<(event: MessageEvent) => void> = [];
  readonly coordinator = new Coordinator({ datasetRevision: 'uncommitted' });
  private registry = new CancellationRegistry();
  received: WorkerRequest[] = [];
  terminated = false;
  private readonly encoder = new SnapshotEncoder();

  constructor(private readonly wire = false) {}

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    const cloned = structuredClone(message, { transfer }) as WorkerRequest;
    this.received.push(cloned);
    setTimeout(() => {
      void handleWorkerRequest(
        cloned,
        this.coordinator.handlers(),
        (reply: WorkerReply) => {
          const packet = this.wire ? this.encoder.encode(reply) : reply;
          const out = structuredClone(packet, { transfer: transferablesOf(packet) });
          for (const listener of this.listeners) listener({ data: out } as MessageEvent);
        },
        this.registry,
      );
    }, 0);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    if (type === 'message') this.listeners.push(listener);
  }

  removeEventListener(type: string, listener: (event: MessageEvent) => void): void {
    if (type !== 'message') return;
    this.listeners = this.listeners.filter((candidate) => candidate !== listener);
  }

  terminate(): void {
    this.terminated = true;
    this.listeners = [];
  }
}

/** A client wired to an in-process worker, plus the worker for assertions. */
export function inProcessClient(options: { timeoutMs?: number } = {}): {
  worker: InProcessWorker;
  client: WorkerClient;
} {
  const worker = new InProcessWorker();
  return { worker, client: new WorkerClient(worker, { timeoutMs: options.timeoutMs ?? 0 }) };
}
