/**
 * Worker client (task 04): the host-side half of the worker protocol.
 *
 * `WorkerClient` owns a `RequestScheduler` and one transport. Everything the UI
 * asks for goes through here, so request ids, revision filtering, cancellation,
 * timeouts and transfer ownership exist in exactly one place.
 *
 * The transport is an interface because the browser has a real `Worker` while
 * node tests run the same dispatcher in-process.
 */
import { RequestScheduler, type ReplyListener } from "./request-scheduler.ts";
import { transferablesOf } from "../worker/transfer.ts";
import { SnapshotWorkerTransport } from '../worker/snapshot-transport.ts';
import type {
  BuildTilesPayload,
  ParsePayload,
  QueryWindowPayload,
  WorkerOperation,
  WorkerReply,
  WorkerRequest,
} from "../protocol.ts";
import type { ParsedDataset } from "@genome-wallpaper/core";

/** The subset of `Worker` the client needs. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener?(type: "message", listener: (event: MessageEvent) => void): void;
  terminate?(): void;
}

export interface RevisionContext {
  datasetRevision: string;
  viewRevision: number;
}

export interface WorkerClientOptions {
  timeoutMs?: number;
  onReply?: ReplyListener;
  onCrash?: () => void;
}

export class WorkerClient {
  readonly scheduler: RequestScheduler;
  private readonly worker: WorkerLike;
  private readonly listener: (event: MessageEvent) => void;
  private disposed = false;
  private readonly crashListener: EventListener;

  constructor(worker: WorkerLike, options: WorkerClientOptions = {}) {
    this.worker = worker;
    this.scheduler = new RequestScheduler({
      send: (request) => {
        // Raw bytes travel by transfer: the payload's buffers leave this thread.
        this.worker.postMessage(request, transferablesOf(request.payload));
      },
      onReply: options.onReply,
      timeoutMs: options.timeoutMs,
    });
    this.listener = (event: MessageEvent): void => {
      this.scheduler.receive(event.data as WorkerReply);
    };
    this.worker.addEventListener("message", this.listener);
    this.crashListener = () => { this.handleCrash(); options.onCrash?.(); };
    (worker as unknown as EventTarget).addEventListener?.('error', this.crashListener);
    (worker as unknown as EventTarget).addEventListener?.('messageerror', this.crashListener);
  }

  call(operation: WorkerOperation, payload: unknown, context: RevisionContext): Promise<WorkerReply> {
    return this.scheduler.request(operation, payload, context);
  }

  parse(files: ParsePayload["files"], context: RevisionContext): Promise<WorkerReply> {
    return this.call("parse", { files } satisfies ParsePayload, context);
  }

  attachDataset(dataset: ParsedDataset, context: RevisionContext): Promise<WorkerReply> {
    return this.call("analyse", { kind: "attachDataset", dataset }, context);
  }

  queryWindow(payload: QueryWindowPayload, context: RevisionContext): Promise<WorkerReply> {
    return this.call("queryWindow", payload, context);
  }

  buildTiles(payload: BuildTilesPayload, context: RevisionContext): Promise<WorkerReply> {
    return this.call("buildTiles", payload, context);
  }

  cancel(targetRequestId: number): Promise<WorkerReply> {
    return this.scheduler.cancel(targetRequestId);
  }

  setActiveRevision(datasetRevision: string): void {
    this.scheduler.setActiveRevision(datasetRevision);
  }

  invalidate(datasetRevision: string): void {
    this.scheduler.invalidate(datasetRevision);
  }

  /** The worker died: settle everything instead of leaking promises. */
  handleCrash(message = "worker stopped responding"): void {
    this.scheduler.failAll("WORKER_CRASHED", message);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scheduler.failAll("WORKER_DISPOSED", "worker client was disposed");
    this.worker.removeEventListener?.("message", this.listener);
    (this.worker as unknown as EventTarget).removeEventListener?.('error', this.crashListener);
    (this.worker as unknown as EventTarget).removeEventListener?.('messageerror', this.crashListener);
    this.worker.terminate?.();
  }
}

/** Build the classic Worker transport used by the shipped static bundle. */
export function createBrowserWorker(url: URL | string): WorkerLike {
  return new SnapshotWorkerTransport(new Worker(url, { name: "genome-wallpaper-worker" }));
}
