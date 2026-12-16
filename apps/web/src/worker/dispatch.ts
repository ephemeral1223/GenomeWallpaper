/**
 * Worker entry dispatch (task 04). `handleWorkerRequest` is a pure function
 * that routes a `WorkerRequest` to an injectable handler and emits `WorkerReply`
 * envelopes. Handlers return a `WorkerReplyBody` (status/payload/error only);
 * the dispatcher fills in the shared envelope fields (schemaVersion,
 * requestId, datasetRevision, viewRevision).
 *
 * Cancellation is tracked here because a `cancel` request is a *separate*
 * request that targets another requestId: the `CancellationRegistry` holds the
 * active ids and per-id flag, handlers poll `context.isCancelled()` at their
 * yield points, and a cancelled target ends with `status:"cancelled"` instead
 * of a late success (T04-F04).
 */

import type {
  AnalysePayload,
  BuildTilesPayload,
  CancelPayload,
  ParsePayload,
  QueryWindowPayload,
  WorkerReply,
  WorkerRequest,
} from "../protocol.ts";

/** Reply without the shared envelope fields (filled by the dispatcher). */
export type WorkerReplyBody = Pick<WorkerReply, "status" | "payload" | "error">;

/** An async stream of reply bodies for streamable operations. */
export type ReplyStream = AsyncGenerator<WorkerReplyBody>;

/** Per-request execution context handed to every handler. */
export interface HandlerContext {
  requestId: number;
  datasetRevision?: string;
  viewRevision?: number;
  /** True once a `cancel` request targeting this id has been accepted. */
  isCancelled: () => boolean;
}

export interface WorkerHandlers {
  parse(payload: ParsePayload, context: HandlerContext): ReplyStream;
  analyse(payload: AnalysePayload, context: HandlerContext): ReplyStream;
  queryWindow(payload: QueryWindowPayload, context: HandlerContext): ReplyStream;
  buildTiles(payload: BuildTilesPayload, context: HandlerContext): ReplyStream;
}

/** Active request ids and their cancellation flags. */
export class CancellationRegistry {
  private readonly active = new Map<number, boolean>();

  begin(requestId: number): void {
    this.active.set(requestId, false);
  }

  end(requestId: number): void {
    this.active.delete(requestId);
  }

  /** Accept a cancel for an active target; false when it already settled. */
  cancel(requestId: number): boolean {
    if (!this.active.has(requestId)) return false;
    this.active.set(requestId, true);
    return true;
  }

  isCancelled(requestId: number): boolean {
    return this.active.get(requestId) === true;
  }

  get size(): number {
    return this.active.size;
  }
}

interface EnvelopeBase {
  schemaVersion: 1;
  requestId: number;
  datasetRevision: string;
  viewRevision: number;
}

/**
 * Route one request, calling `enqueueReply` with each emitted envelope in
 * order. Any handler throw is converted to a single `error` reply (unless the
 * request was cancelled, in which case `cancelled` wins).
 */
export async function handleWorkerRequest(
  request: WorkerRequest,
  handlers: WorkerHandlers,
  enqueueReply: (reply: WorkerReply) => void,
  registry: CancellationRegistry = new CancellationRegistry(),
): Promise<void> {
  const base: EnvelopeBase = {
    schemaVersion: 1,
    requestId: request.requestId,
    datasetRevision: request.datasetRevision,
    viewRevision: request.viewRevision,
  };
  const emit = (body: WorkerReplyBody): void => {
    if (body.status !== 'progress') registry.end(request.requestId);
    enqueueReply({ ...base, ...body });
  };
  const context: HandlerContext = {
    requestId: request.requestId,
    datasetRevision: request.datasetRevision,
    viewRevision: request.viewRevision,
    isCancelled: () => registry.isCancelled(request.requestId),
  };

  if (request.operation !== "cancel") registry.begin(request.requestId);
  try {
    switch (request.operation) {
      case "parse":
        await drain(handlers.parse(request.payload as ParsePayload, context), emit, context);
        return;
      case "analyse":
        await drain(handlers.analyse(request.payload as AnalysePayload, context), emit, context);
        return;
      case "queryWindow":
        await drain(handlers.queryWindow(request.payload as QueryWindowPayload, context), emit, context);
        return;
      case "buildTiles":
        await drain(handlers.buildTiles(request.payload as BuildTilesPayload, context), emit, context);
        return;
      case "cancel": {
        const payload = request.payload as CancelPayload;
        // Cancellation is a dispatcher concern: the registry owns the active
        // ids, and the target flips to `cancelled` at its own next yield point.
        const accepted = registry.cancel(payload.targetRequestId);
        emit({ status: "success", payload: { targetRequestId: payload.targetRequestId, accepted } });
        return;
      }
      default:
        emit({
          status: "error",
          error: { code: "UNSUPPORTED_OPERATION", message: `unknown operation ${request.operation}` },
        });
    }
  } catch (err) {
    if (context.isCancelled()) {
      emit({ status: "cancelled" });
    } else {
      emit({
        status: "error",
        error: {
          code: "WORKER_INTERNAL",
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  } finally {
    registry.end(request.requestId);
  }
}

async function drain(
  stream: ReplyStream,
  emit: (body: WorkerReplyBody) => void,
  context: HandlerContext,
): Promise<void> {
  for await (const body of stream) {
    if (body.status !== "progress" && body.status !== "success") {
      emit(body);
      return;
    }
    if (context.isCancelled()) {
      emit({ status: "cancelled" });
      return;
    }
    emit(body);
    if (body.status === 'success') return;
    // Yield a macrotask between chunks so the host can deliver a `cancel`
    // message mid-job; without this a chunked job would only see it after it
    // finished, which defeats cancellation.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}
