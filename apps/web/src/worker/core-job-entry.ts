import { computeCoreJob } from './core-job.ts';
import { transferablesOf } from './transfer.ts';
const scope = self as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage(value: unknown, transfers?: Transferable[]): void };
scope.onmessage = e => {
  try {
    const value = computeCoreJob(e.data.kind, e.data.payload);
    scope.postMessage({ ok: true, value }, transferablesOf(value));
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
