import type { BridgeState, DatasetManifest, Feature, StatisticsTile } from "@genome-wallpaper/core";
import type { BridgeEndpoint } from "./url.ts";

/** Failure classes the shell must tell apart (`docs/interface-contracts.md` §8).
 * HTTP failures keep the host error code (`UNAUTHORIZED`, `REVISION_MISMATCH`, ...). */
export class BridgeError extends Error {
  readonly code: string;
  readonly status: number | null;

  constructor(code: string, message: string, status: number | null = null) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.status = status;
  }
}

export interface BridgeResponseLike {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  headers: { get(name: string): string | null };
}

export type BridgeFetch = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<BridgeResponseLike>;

export interface BridgeClientOptions {
  endpoint: BridgeEndpoint;
  fetchImpl?: BridgeFetch;
  /** Contract: every bridge request times out after 3 s. */
  timeoutMs?: number;
  setTimer?: (handler: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface SequenceWindow {
  recordId: string;
  start: number;
  end: number;
  sequence: Uint8Array;
}

export interface FeatureWindowPage {
  schemaVersion: 1;
  datasetRevision: string;
  recordId: string;
  total: number;
  offset: number;
  limit: number;
  items: Feature[];
}

export interface SequenceQuery {
  datasetRevision: string;
  recordId: string;
  start: number;
  end: number;
}

export interface FeatureQuery extends SequenceQuery {
  offset?: number;
  limit?: number;
}

export interface TileQuery {
  datasetRevision: string;
  recordId: string;
  level: number;
  tileIndex: number;
}

const STATUSES: readonly string[] = ["ready", "importing", "noDataset"];

/** Read-only HTTP client for one bridge instance. It never mutates host state. */
export class BridgeClient {
  readonly endpoint: BridgeEndpoint;
  private readonly fetchImpl: BridgeFetch;
  private readonly timeoutMs: number;
  private readonly setTimer: (handler: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly pending = new Set<AbortController>();
  cancelPending(): void { for (const controller of this.pending) controller.abort(); this.pending.clear(); }

  constructor(options: BridgeClientOptions) {
    this.endpoint = options.endpoint;
    // Browser fetch must retain its Window receiver; invoking an extracted
    // method on BridgeClient throws Illegal invocation before any HTTP request.
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.setTimer = options.setTimer ?? ((handler, ms) => setTimeout(handler, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  async state(): Promise<BridgeState> {
    const body = await this.requestJson("state", null);
    const state = body as Partial<BridgeState> | null;
    if (
      !state ||
      state.schemaVersion !== 1 ||
      typeof state.bridgeInstanceId !== "string" ||
      state.bridgeInstanceId.length === 0 ||
      typeof state.stateRevision !== "number" ||
      typeof state.status !== "string" ||
      !STATUSES.includes(state.status) ||
      !(state.navigation === null || (state.navigation !== undefined && typeof state.navigation.navCommandSeq === "number"))
    ) {
      throw new BridgeError("BRIDGE_BAD_PAYLOAD", "state response does not match BridgeState");
    }
    return state as BridgeState;
  }

  async manifest(): Promise<DatasetManifest> {
    const body = await this.requestJson("manifest", null);
    const manifest = body as Partial<DatasetManifest> | null;
    if (
      !manifest ||
      manifest.schemaVersion !== 1 ||
      typeof manifest.datasetId !== "string" ||
      typeof manifest.datasetRevision !== "string" ||
      !Array.isArray(manifest.records)
    ) {
      throw new BridgeError("BRIDGE_BAD_PAYLOAD", "manifest response does not match DatasetManifest");
    }
    return manifest as DatasetManifest;
  }

  async sequence(query: SequenceQuery): Promise<SequenceWindow> {
    const response = await this.send("sequence", {
      datasetRevision: query.datasetRevision,
      recordId: query.recordId,
      start: query.start,
      end: query.end,
    });
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const expected = query.end - query.start;
    const recordId = response.headers.get("X-DNAWALL-Record-Id");
    const start = response.headers.get("X-DNAWALL-Start");
    const end = response.headers.get("X-DNAWALL-End");
    if (bytes.byteLength !== expected || response.headers.get('X-DNAWALL-Dataset-Revision') !== query.datasetRevision || recordId !== query.recordId || start !== String(query.start) || end !== String(query.end)) {
      throw new BridgeError("BRIDGE_BAD_PAYLOAD", "sequence response headers or length disagree with the request");
    }
    return { recordId, start: query.start, end: query.end, sequence: bytes };
  }

  async features(query: FeatureQuery): Promise<FeatureWindowPage> {
    const params: Record<string, string | number> = {
      datasetRevision: query.datasetRevision,
      recordId: query.recordId,
      start: query.start,
      end: query.end,
    };
    if (query.offset !== undefined) params.offset = query.offset;
    if (query.limit !== undefined) params.limit = query.limit;
    const body = (await this.requestJson("features", params)) as Partial<FeatureWindowPage> | null;
    if (!body || body.schemaVersion !== 1 || body.datasetRevision !== query.datasetRevision || body.recordId !== query.recordId || body.offset !== (query.offset ?? 0) || !Array.isArray(body.items) || typeof body.total !== "number" || body.items.some(f => f.recordId !== query.recordId)) {
      throw new BridgeError("BRIDGE_BAD_PAYLOAD", "features response does not match FeaturePage");
    }
    return body as FeatureWindowPage;
  }

  async tile(query: TileQuery): Promise<StatisticsTile> {
    const body = await this.requestJson("tiles", {
      datasetRevision: query.datasetRevision,
      recordId: query.recordId,
      level: query.level,
      tileIndex: query.tileIndex,
    });
    const tile = body as Partial<StatisticsTile> | null;
    if (!tile || tile.schemaVersion !== 1 || tile.datasetRevision !== query.datasetRevision || tile.recordId !== query.recordId || tile.level !== query.level || tile.tileIndex !== query.tileIndex || !Array.isArray(tile.bins)) {
      throw new BridgeError("BRIDGE_BAD_PAYLOAD", "tile response does not match StatisticsTile");
    }
    return tile as StatisticsTile;
  }

  private async requestJson(endpoint: string, query: Record<string, string | number> | null): Promise<unknown> {
    const response = await this.send(endpoint, query);
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new BridgeError("BRIDGE_BAD_PAYLOAD", endpoint + " response is not JSON");
    }
  }

  private async send(endpoint: string, query: Record<string, string | number> | null): Promise<BridgeResponseLike> {
    const search = query
      ? new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)])).toString()
      : "";
    const url = this.endpoint.baseUrl + endpoint + (search.length > 0 ? "?" + search : "");
    const controller = new AbortController();
    this.pending.add(controller);
    let timedOut = false;
    const timer = this.setTimer(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new BridgeError(timedOut ? 'BRIDGE_TIMEOUT' : 'BRIDGE_UNREACHABLE', timedOut ? 'bridge request timed out' : 'bridge request cancelled')), { once: true }));
      return await Promise.race([aborted, (async () => {
        const response = await this.fetchImpl(url, {
          signal: controller.signal,
          headers: { Accept: "application/json, application/octet-stream" },
        });
        // Keep the same deadline and cancellation scope through body consumption.
        const binary = response.ok && endpoint === 'sequence';
        const buffer = binary ? await response.arrayBuffer() : new ArrayBuffer(0);
        const text = binary ? '' : await response.text();
        const buffered = { ok: response.ok, status: response.status, headers: response.headers, text: async () => text, arrayBuffer: async () => buffer };
        if (!response.ok) throw await this.toError(buffered);
        return buffered;
      })()]);
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      if (timedOut) throw new BridgeError("BRIDGE_TIMEOUT", "bridge request timed out after " + this.timeoutMs + "ms");
      throw new BridgeError("BRIDGE_UNREACHABLE", "bridge is unreachable");
    } finally {
      this.clearTimer(timer);
      this.pending.delete(controller);
    }
  }

  private async toError(response: BridgeResponseLike): Promise<BridgeError> {
    let code = "BRIDGE_HTTP_ERROR";
    let message = "bridge responded with HTTP " + response.status;
    try {
      const body = JSON.parse(await response.text()) as { error?: { code?: unknown; message?: unknown } };
      if (body && body.error && typeof body.error.code === "string") code = body.error.code;
      if (body && body.error && typeof body.error.message === "string") message = body.error.message;
    } catch {
      // Body is not the JSON error envelope; keep the HTTP status as the fact.
    }
    return new BridgeError(code, message, response.status);
  }
}
