import type { BridgeState, DatasetManifest, NavigationCommand } from "@genome-wallpaper/core";
import { BridgeError, type BridgeClient } from "./client.ts";

export type BridgeConnectionStatus = "connected" | "disconnected";

export interface BridgeSessionOptions {
  client: BridgeClient;
  /** Contract: the renderer polls state every 500 ms. */
  pollIntervalMs?: number;
  /** Contract: retry after 1 s, 2 s, 5 s, then stay at 5 s. */
  retryDelaysMs?: readonly number[];
  onState?: (state: BridgeState) => void;
  /** Fired after a manifest was fetched and validated for a new instance or revision. */
  onDataset?: (manifest: DatasetManifest) => void | Promise<void>;
  onConnection?: (status: BridgeConnectionStatus, error: BridgeError | null) => void;
  /** Fired once per navigation command; a repeated navCommandSeq never fires again. */
  onNavigation?: (navigation: NavigationCommand, manifest: DatasetManifest) => void;
  setTimer?: (handler: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Polls the read-only bridge and decides *when* an external command counts.
 *
 * Contract rules implemented here (`docs/interface-contracts.md` §8):
 * - a navigation command applies only when its seq is greater than the last
 *   applied seq in the same instance key (address + bridgeInstanceId);
 * - an instance change clears the applied seq and revalidates the manifest
 *   before the new instance may navigate;
 * - a dataset revision change is validated before it replaces the snapshot;
 * - a disconnect keeps the last snapshot for display, reports the link as
 *   degraded and refuses new navigation; it never swaps in demo data.
 */
export class BridgeSession {
  private readonly options: BridgeSessionOptions;
  private readonly pollIntervalMs: number;
  private readonly retryDelaysMs: readonly number[];
  private readonly setTimer: (handler: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private timer: unknown = null;
  private stopped = true;
  private polling = false;
  private failures = 0;
  private instanceKey: string | null = null;
  private manifestValue: DatasetManifest | null = null;
  private appliedSeq = 0;
  private connection: BridgeConnectionStatus = "disconnected";
  private snapshot: BridgeState | null = null;
  private failure: BridgeError | null = null;

  constructor(options: BridgeSessionOptions) {
    this.options = options;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.retryDelaysMs = options.retryDelaysMs ?? [1000, 2000, 5000];
    this.setTimer = options.setTimer ?? ((handler, ms) => setTimeout(handler, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  get status(): BridgeConnectionStatus {
    return this.connection;
  }

  /** The last validated state; kept after a disconnect so the shell shows a stale, marked snapshot. */
  get retainedState(): BridgeState | null {
    return this.snapshot;
  }

  get currentManifest(): DatasetManifest | null {
    return this.manifestValue;
  }

  get lastError(): BridgeError | null {
    return this.failure;
  }

  get lastAppliedSeq(): number {
    return this.appliedSeq;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.poll();
    }, ms);
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.polling) return;
    this.polling = true;
    try {
      const state = await this.options.client.state();
      if (this.stopped) return;
      this.snapshot = state;
      await this.ingest(state);
      if (this.stopped) return;
      this.failures = 0;
      this.setConnection("connected", null);
      this.polling = false;
      this.schedule(this.pollIntervalMs);
    } catch (error) {
      if (this.stopped) return;
      this.polling = false;
      this.failures += 1;
      this.setConnection("disconnected", toBridgeError(error));
      this.schedule(this.retryDelay());
    } finally { this.polling = false; }
  }

  private async ingest(state: BridgeState): Promise<void> {
    this.options.onState?.(state);
    const key = this.options.client.endpoint.baseUrl + "|" + state.bridgeInstanceId;
    if (key !== this.instanceKey) {
      // A new host process owns a fresh seq scope; the old applied seq is meaningless here.
      this.instanceKey = key;
      this.manifestValue = null;
      this.appliedSeq = 0;
    }
    if (state.status === "noDataset") { this.manifestValue = null; return; }
    if (this.manifestValue === null) await this.loadManifest();
    if (this.stopped) return;
    const navigation = state.navigation;
    if (!navigation || navigation.navCommandSeq <= this.appliedSeq) return;
    let manifest = this.manifestValue;
    if (manifest === null || manifest.datasetRevision !== navigation.datasetRevision) {
      manifest = await this.loadManifest();
      if (this.stopped) return;
      if (manifest.datasetRevision !== navigation.datasetRevision) {
        throw new BridgeError(
          "REVISION_MISMATCH",
          "navigation targets revision " + navigation.datasetRevision + " but the host reports " + manifest.datasetRevision,
        );
      }
    }
    this.appliedSeq = navigation.navCommandSeq;
    this.options.onNavigation?.(navigation, manifest);
  }

  private async loadManifest(): Promise<DatasetManifest> {
    const manifest = await this.options.client.manifest();
    if (this.stopped) throw new BridgeError('SESSION_STOPPED', 'bridge session stopped');
    const changed = this.manifestValue === null || this.manifestValue.datasetRevision !== manifest.datasetRevision;
    this.manifestValue = manifest;
    if (changed) await this.options.onDataset?.(manifest);
    return manifest;
  }

  private retryDelay(): number {
    const delays = this.retryDelaysMs;
    const index = Math.min(this.failures - 1, delays.length - 1);
    return delays[index] ?? 5000;
  }

  private setConnection(status: BridgeConnectionStatus, error: BridgeError | null): void {
    this.failure = error;
    if (this.connection === status) return;
    this.connection = status;
    this.options.onConnection?.(status, error);
  }
}

function toBridgeError(error: unknown): BridgeError {
  if (error instanceof BridgeError) return error;
  return new BridgeError("BRIDGE_UNREACHABLE", error instanceof Error ? error.message : "bridge request failed");
}
