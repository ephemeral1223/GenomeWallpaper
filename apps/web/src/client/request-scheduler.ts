/**
 * Client-side request scheduler (task 04). Owns the monotonic `requestId`
 * counter, tracks in-flight requests per `(datasetRevision, viewRevision)`,
 * matches out-of-order replies back to their resolvers, and applies
 * cancellation and stale-revision invalidation.
 *
 * Rules this class enforces (T04-F03):
 * - `progress` never settles a request: it is forwarded to listeners and the
 *   entry stays in flight until `success`/`error`/`cancelled`.
 * - Only a reply whose envelope matches the issued request settles it; a
 *   mismatched datasetRevision is a stale reply and settles as `cancelled`
 *   only when the dataset is no longer active.
 * - Whatever settles an in-flight request (reply, timeout, transport failure,
 *   worker crash) settles it exactly once, so no promise leaks.
 *
 * Pure TS: testable in node; the browser glue posts/receives real messages.
 */

import type { WorkerOperation, WorkerReply, WorkerRequest } from "../protocol.ts";

export type ReplyListener = (reply: WorkerReply) => void;

export interface RequestSchedulerOptions {
  /** Called to deliver a request to the worker transport. */
  send: (request: WorkerRequest) => void;
  /** Called for every reply, including `progress`. */
  onReply?: ReplyListener;
  /** Per-request deadline; 0 disables the timer. Default 30000ms. */
  timeoutMs?: number;
  /** Timer injection for tests; defaults to the global timer. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const SETTLE_STATUSES: ReadonlySet<WorkerReply["status"]> = new Set([
  'success',
  'error',
  'cancelled',
]);

interface Inflight {
  requestId: number;
  operation: WorkerOperation;
  payload: unknown;
  datasetRevision: string;
  viewRevision: number;
  resolve: (reply: WorkerReply) => void;
  timer: unknown;
}

export class RequestScheduler {
  private readonly send: (request: WorkerRequest) => void;
  private readonly onReply?: ReplyListener;
  private readonly timeoutMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private nextId = 0;
  private inflight = new Map<number, Inflight>();
  /** Latest committed datasetRevision per dataset; drives staleness. */
  private latestRevision = new Map<string, { datasetRevision: string; viewRevision: number }>();
  /** Highest viewRevision issued per datasetRevision: anything below it is stale. */
  private maxIssued = new Map<string, number>();
  /** The dataset the app currently displays; replies from other datasets are stale. */
  private activeRevision: string | null = null;
  private latestQuery = new Map<string, number>();

  constructor(options: RequestSchedulerOptions) {
    this.send = options.send;
    this.onReply = options.onReply;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Issue a request with the given revision context. */
  request(
    operation: WorkerOperation,
    payload: unknown,
    context: { datasetRevision: string; viewRevision: number },
  ): Promise<WorkerReply> {
    const requestId = this.nextId++;
    const request: WorkerRequest = {
      schemaVersion: 1,
      requestId,
      datasetRevision: context.datasetRevision,
      viewRevision: context.viewRevision,
      operation,
      payload,
    };
    const issued = this.maxIssued.get(context.datasetRevision) ?? 0;
    if (operation === 'queryWindow') this.latestQuery.set(context.datasetRevision, requestId);
    if (context.viewRevision > issued) this.maxIssued.set(context.datasetRevision, context.viewRevision);
    return new Promise<WorkerReply>((resolve) => {
      const timer =
        this.timeoutMs > 0
          ? this.setTimer(() => {
              this.settle(requestId, {
                schemaVersion: 1,
                requestId,
                datasetRevision: context.datasetRevision,
                viewRevision: context.viewRevision,
                status: "error",
                error: { code: "REQUEST_TIMEOUT", message: `request ${requestId} (${operation}) timed out` },
              });
            }, this.timeoutMs)
          : null;
      this.inflight.set(requestId, {
        requestId,
        operation,
        payload,
        datasetRevision: context.datasetRevision,
        viewRevision: context.viewRevision,
        resolve,
        timer,
      });
      try {
        this.send(request);
      } catch (err) {
        this.settle(requestId, {
          schemaVersion: 1,
          requestId,
          datasetRevision: context.datasetRevision,
          viewRevision: context.viewRevision,
          status: "error",
          error: { code: "SEND_FAILED", message: err instanceof Error ? err.message : String(err) },
        });
      }
    });
  }

  /** Synthesize a cancel request in the revision context of its target. */
  cancel(targetRequestId: number): Promise<WorkerReply> {
    const target = this.inflight.get(targetRequestId);
    const context = target
      ? { datasetRevision: target.datasetRevision, viewRevision: target.viewRevision }
      : { datasetRevision: this.activeRevision ?? "", viewRevision: 0 };
    return this.request("cancel", { targetRequestId }, context);
  }

  /** Handle an incoming reply. `progress` is forwarded but never settles. */
  receive(reply: WorkerReply): void {
    const entry = this.inflight.get(reply.requestId);
    if (!entry) return; // unknown/expired request: nothing to settle
    if (reply.schemaVersion !== 1 || reply.datasetRevision !== entry.datasetRevision || reply.viewRevision !== entry.viewRevision || (entry.operation === 'queryWindow' && (!this.isCurrent(reply) || this.latestQuery.get(reply.datasetRevision) !== reply.requestId))) {
      // A reply from a superseded dataset must not resolve the request that
      // belongs to the current one.
      this.settle(reply.requestId, {
        schemaVersion: 1,
        requestId: entry.requestId,
        datasetRevision: entry.datasetRevision,
        viewRevision: entry.viewRevision,
        status: "cancelled",
        error: { code: "STALE_DATASET", message: `reply belongs to ${reply.datasetRevision}` },
      });
      return;
    }
    if (reply.status !== 'progress' && !SETTLE_STATUSES.has(reply.status)) return;
    if (entry.operation === 'queryWindow' && reply.status === 'success') {
      const original = entry.payload as { state: { recordId: string }; analysisRevision: string };
      const snapshot = reply.payload as { state?: { datasetRevision: string; viewRevision: number; recordId: string } };
      if (!snapshot?.state || snapshot.state.datasetRevision !== reply.datasetRevision || snapshot.state.viewRevision !== reply.viewRevision || snapshot.state.recordId !== original.state.recordId) {
        this.fail(reply.requestId, 'SNAPSHOT_IDENTITY_MISMATCH', 'worker snapshot does not match the requested view');
        return;
      }
    }
    this.onReply?.(reply);
    if (reply.status === 'progress') return;
    this.settle(reply.requestId, reply);
  }

  /**
   * Settle a request without a worker reply: transport failure, worker crash,
   * or an explicit abort. Safe to call for an unknown/already settled id.
   */
  fail(requestId: number, code: string, message: string): void {
    const entry = this.inflight.get(requestId);
    if (!entry) return;
    this.settle(requestId, {
      schemaVersion: 1,
      requestId,
      datasetRevision: entry.datasetRevision,
      viewRevision: entry.viewRevision,
      status: "error",
      error: { code, message },
    });
  }

  /** Settle every in-flight request (worker crash / teardown). */
  failAll(code: string, message: string): void {
    for (const requestId of [...this.inflight.keys()]) this.fail(requestId, code, message);
  }

  /** Mark the dataset the app now displays; replies from others become stale. */
  setActiveRevision(datasetRevision: string): void {
    this.activeRevision = datasetRevision;
  }

  /** Drop every in-flight request of a dataset that was replaced. */
  invalidate(datasetRevision: string): void {
    for (const entry of [...this.inflight.values()]) {
      if (entry.datasetRevision !== datasetRevision) continue;
      this.settle(entry.requestId, {
        schemaVersion: 1,
        requestId: entry.requestId,
        datasetRevision: entry.datasetRevision,
        viewRevision: entry.viewRevision,
        status: "cancelled",
        error: { code: "DATASET_REPLACED", message: "dataset revision was replaced" },
      });
    }
  }

  /** Number of currently in-flight requests. */
  get pending(): number {
    return this.inflight.size;
  }

  /**
   * True when a reply still belongs to the newest view revision issued for its
   * dataset (T04-R02: a slow worker result never overwrites a newer window).
   */
  isCurrent(reply: WorkerReply): boolean {
    if (this.activeRevision !== null && reply.datasetRevision !== this.activeRevision) return false;
    return reply.viewRevision >= (this.maxIssued.get(reply.datasetRevision) ?? 0);
  }

  /** Latest committed revision for a dataset, or undefined. */
  committed(datasetRevision: string): { datasetRevision: string; viewRevision: number } | undefined {
    return this.latestRevision.get(datasetRevision);
  }

  private settle(requestId: number, reply: WorkerReply): void {
    const entry = this.inflight.get(requestId);
    if (!entry) return;
    this.inflight.delete(requestId);
    if (entry.timer !== null) this.clearTimer(entry.timer);
    if (reply.status === "success") this.commitRevision(entry);
    entry.resolve(reply);
  }

  private commitRevision(entry: Inflight): void {
    const previous = this.latestRevision.get(entry.datasetRevision);
    if (previous && previous.viewRevision > entry.viewRevision) return; // never regress
    this.latestRevision.set(entry.datasetRevision, {
      datasetRevision: entry.datasetRevision,
      viewRevision: entry.viewRevision,
    });
  }
}
