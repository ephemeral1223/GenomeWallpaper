import { Coordinator } from '../src/worker/coordinator.ts';
import { CancellationRegistry, handleWorkerRequest } from '../src/worker/dispatch.ts';
import { transferablesOf } from '../src/worker/transfer.ts';
import type { WorkerRequest } from '../src/protocol.ts';

/** Real protocol and transfer ownership, with only the browser transport replaced. */
export class InProcessWorker {
  private readonly events = new EventTarget();
  readonly coordinator = new Coordinator({ datasetRevision: 'unattached' });
  private readonly registry = new CancellationRegistry();
  private stopped = false;
  postMessage(value: unknown, transfer: Transferable[] = []): void {
    const request = structuredClone(value, { transfer }) as WorkerRequest;
    queueMicrotask(() => {
      if (this.stopped) return;
      void handleWorkerRequest(request, this.coordinator.handlers(), reply => {
        if (!this.stopped) this.events.dispatchEvent(new MessageEvent('message', { data: structuredClone(reply, { transfer: transferablesOf(reply.payload) }) }));
      }, this.registry);
    });
  }
  terminate(): void { this.stopped = true; }
  addEventListener(type: string, listener: (event: MessageEvent) => void): void { this.events.addEventListener(type, listener as EventListener); }
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void { this.events.removeEventListener(type, listener as EventListener); }
  crash(): void { this.events.dispatchEvent(new Event('error')); }
}
