import { BridgeClient, BridgeError, type BridgeClientOptions } from "./client.ts";
import { BridgeSession } from "./session.ts";
import { loadBridgeView, type BridgeViewData } from "./load.ts";
import { parseBridgeUrl } from "./url.ts";

export type BridgeEventKind =
  | "connected"
  | "disconnected"
  | "manifest"
  | "navigation"
  | "view"
  | "navigation_failed"
  | "stopped";

export interface BridgeEvent {
  at: number;
  kind: BridgeEventKind;
  /** Human-readable and redacted: the bridge token never appears here. */
  detail: string;
}

export interface BridgeBootOptions {
  detailWindowBp?: number;
  contextWindowBp?: number;
  now?: () => number;
  fetchImpl?: BridgeClientOptions["fetchImpl"];
  pollIntervalMs?: number;
  setTimer?: (handler: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onEvent?: (event: BridgeEvent) => void;
  onView?: (view: BridgeViewData) => void;
}

export interface BridgeBoot {
  /** Scheme, host and port only, so a diagnostic log can never leak the token. */
  readonly origin: string;
  readonly session: BridgeSession;
  readonly events: readonly BridgeEvent[];
  loadRecord(recordId: string): Promise<BridgeViewData['dataset']>;
  stop(): void;
}

/**
 * Starts the read-only bridge client when the page was opened with a bridge
 * query parameter. Returns null for a plain preview: the HUD then keeps
 * rendering its local dataset and never pretends to be connected.
 */
export function startBridgeFromSearch(search: string, options: BridgeBootOptions = {}): BridgeBoot | null {
  const raw = new URLSearchParams(search).get("bridge");
  if (raw === null) return null;
  return startBridge(raw, options);
}

export function startBridge(raw: string, options: BridgeBootOptions = {}): BridgeBoot {
  const endpoint = parseBridgeUrl(raw);
  if (!endpoint) {
    throw new BridgeError("BRIDGE_URL_INVALID", "bridge address must be http://127.0.0.1:<port>/v1/<token>/");
  }
  const events: BridgeEvent[] = [];
  let generation = 0;
  let cachedDataset: BridgeViewData['dataset'] | undefined;
  const now = options.now ?? (() => Date.now());
  const emit = (kind: BridgeEventKind, detail: string): void => {
    const event: BridgeEvent = { at: now(), kind, detail };
    events.push(event);
    options.onEvent?.(event);
  };
  const clientOptions: BridgeClientOptions = { endpoint };
  if (options.fetchImpl) clientOptions.fetchImpl = options.fetchImpl;
  const client = new BridgeClient(clientOptions);
  const detailWindowBp = options.detailWindowBp ?? 56;
  const contextWindowBp = options.contextWindowBp ?? 2048;
  const session = new BridgeSession({
    client,
    onState: state => { if (state.status === 'noDataset') { generation++; cachedDataset = undefined; client.cancelPending(); } },
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
    ...(options.setTimer ? { setTimer: options.setTimer } : {}),
    ...(options.clearTimer ? { clearTimer: options.clearTimer } : {}),
    onConnection: (status, error) => {
      if (status === 'disconnected') { generation++; client.cancelPending(); }
      emit(status, error ? "link degraded: " + error.code : "link up");
    },
    onDataset: (manifest) => {
      generation++;
      cachedDataset = undefined;
      client.cancelPending();
      emit("manifest", "revision " + manifest.datasetRevision + ", " + manifest.records.length + " record(s)");
    },
    onNavigation: (navigation, manifest) => {
      const current = ++generation;
      const bridgeInstanceId = session.retainedState?.bridgeInstanceId;
      client.cancelPending();
      emit("navigation", "seq " + navigation.navCommandSeq + " -> " + navigation.recordId + " at " + navigation.focusBp);
      void loadBridgeView(client, {
        manifest,
        recordId: navigation.recordId,
        focusBp: navigation.focusBp,
        detailWindowBp,
        contextWindowBp,
        selectedFeatureId: navigation.selectedFeatureId,
        selectedRestrictionId: navigation.selectedRestrictionId,
        pauseTravel: navigation.pauseTravel,
        isCurrent: () => current === generation,
        ...(cachedDataset?.manifest.datasetRevision === manifest.datasetRevision && cachedDataset.records[0]?.summary.id === navigation.recordId ? { cachedDataset } : {}),
      })
        .then((view) => {
          if (current !== generation) return;
          cachedDataset = view.dataset;
          emit("view", view.datasetRevision + " " + view.recordId + " detail " + view.detailBp + " bp in " + view.detail.length + " slice(s)");
          options.onView?.({ ...view, bridgeInstanceId, navCommandSeq: navigation.navCommandSeq });
        })
        .catch((error: unknown) => {
          if (current !== generation) return;
          emit("navigation_failed", error instanceof BridgeError ? error.code : "BRIDGE_LOAD_FAILED");
        });
    },
  });
  session.start();
  return {
    origin: endpoint.origin,
    session,
    events,
    loadRecord: async recordId => {
      const manifest = session.currentManifest;
      if (!manifest) throw new BridgeError('NO_DATASET', 'no active bridge dataset');
      const loaded = await loadBridgeView(client, { manifest, recordId, focusBp: 0, detailWindowBp, contextWindowBp });
      return loaded.dataset;
    },
    stop: () => {
      generation++;
      client.cancelPending();
      session.stop();
      emit("stopped", "session stopped");
    },
  };
}
