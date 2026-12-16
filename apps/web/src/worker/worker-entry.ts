/**
 * Worker entry (task 04): the single place where science runs off the main
 * thread. It owns one `Coordinator` and routes every `WorkerRequest` through
 * the dispatcher, so cancellation, envelopes and error mapping are identical to
 * the node tests (`dispatch.test.ts`, `coordinator.test.ts`).
 *
 * Loaded by `createWorkerClient`; the transport decides the Worker URL.
 */
import { CancellationRegistry, handleWorkerRequest } from "./dispatch.ts";
import { Coordinator } from "./coordinator.ts";
import { transferablesOf } from "./transfer.ts";
import type { WorkerReply, WorkerRequest } from "../protocol.ts";
import { SnapshotEncoder } from './snapshot-transport.ts';

/** The slice of `DedicatedWorkerGlobalScope` this entry uses. */
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

// The dataset revision is unknown until the host commits and calls
// attachDataset; parse uses a temporary import id and never touches the store.
const coordinator = new Coordinator({ datasetRevision: "uncommitted" });
const registry = new CancellationRegistry();
const snapshots = new SnapshotEncoder();

scope.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const request = event.data;
  void handleWorkerRequest(request, coordinator.handlers(), post, registry);
};

function post(reply: WorkerReply): void {
  // Returned window bytes travel by transfer; the worker keeps its own copies.
  const packet = snapshots.encode(reply);
  scope.postMessage(packet, transferablesOf(packet));
}
