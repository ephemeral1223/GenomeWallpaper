/**
 * Query coordinator for the interactive view (task 07).
 *
 * Every user gesture becomes one `ViewAction`; the reducer in
 * `view-actions.ts` is the only place that decides whether a scientific
 * revision changed. This class owns the request side:
 *
 * - at most one query in flight, latest-wins queueing;
 * - travel commits are throttled to <=10Hz (contract :365, :413);
 * - a reply is committed only if it is still the newest issued request and
 *   belongs to the active datasetRevision; otherwise it is dropped and the
 *   previous complete snapshot stays on screen (contract :408);
 * - analysis-only changes (ORF) reuse the current viewRevision (:414);
 * - bridge navigation is deduplicated by bridge instance + navCommandSeq
 *   before it reaches the reducer (:718, :720).
 */
import type {
  AnalysisOptions,
  Feature,
  RecordSummary,
  RestrictionHit,
  ViewSnapshot,
  ViewState,
} from '../../../../packages/core/src/index.ts';
import { ANALYSIS_DEFAULTS, type Application, type PresentedView } from './application.ts';
import {
  applySettings,
  initialState,
  reduceView,
  type NavigationCommand,
  type ViewAction,
  type ViewActionContext,
} from './view-actions.ts';

export type ViewPhase = 'idle' | 'loading' | 'ready' | 'error';

export interface ViewStatus {
  phase: ViewPhase;
  /** A scientific query is queued or running. */
  pending: boolean;
  errorCode: string | null;
  requestSeq: number;
  /** Identity of the snapshot the panels must be showing. */
  committed: { datasetRevision: string; viewRevision: number; recordId: string; focusBp: number } | null;
}

export interface ActionLogEntry {
  at: number;
  action: ViewAction['type'];
  reason: string;
  scientific: boolean;
  recordId: string;
  focusBp: number;
  viewRevision: number;
  requestSeq: number;
}

export interface ViewControllerOptions {
  application: Application;
  onCommit: (view: PresentedView) => void;
  onStatus?: (status: ViewStatus) => void;
  /** Travel reached the end of a linear/unknown record. */
  onStopped?: () => void;
  onNavigate?: (state: ViewState) => void;
  /** Minimum milliseconds between two issued queries; contract is 100ms. */
  minIntervalMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  logLimit?: number;
}

const SCIENTIFIC_FIELDS = ['recordId', 'focusBp', 'detailWindowBp', 'contextWindowBp', 'selectedFeatureId', 'selectedRestrictionId'] as const;

export class ViewController {
  private readonly application: Application;
  private readonly onCommit: (view: PresentedView) => void;
  private readonly onStatus?: (status: ViewStatus) => void;
  private readonly onStopped?: () => void;
  private readonly onNavigate?: (state: ViewState) => void;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly logLimit: number;
  private state: ViewState | null = null;
  private fractionBp = 0;
  private committedView: PresentedView | null = null;
  private records: RecordSummary[] = [];
  private features = new Map<string, Feature>();
  private restrictions = new Map<string, RestrictionHit>();
  private analysis: AnalysisOptions = { ...ANALYSIS_DEFAULTS };
  private analysisRevision = 0;
  private requestSeq = 0;
  private inFlight = false;
  private activeRequest = 0;
  private queued = false;
  private timer: unknown = null;
  private lastIssueAt = -Infinity;
  private disposed = false;
  private errorCode: string | null = null;
  private queriesSuspended = false;
  private log: ActionLogEntry[] = [];
  private navigationInstance: string | null = null;
  private lastNavCommandSeq = -Infinity;

  constructor(options: ViewControllerOptions) {
    this.application = options.application;
    this.onCommit = options.onCommit;
    this.onStatus = options.onStatus;
    this.onStopped = options.onStopped;
    this.onNavigate = options.onNavigate;
    this.minIntervalMs = options.minIntervalMs ?? 100;
    this.now = options.now ?? (() => performance.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.logLimit = options.logLimit ?? 200;
  }

  /** Seed from a complete snapshot (bootstrap, import, restore, record switch). */
  attach(view: PresentedView): void {
    this.committedView = view;
    this.application.acceptView?.(view);
    this.state = initialState(view.state);
    this.fractionBp = 0;
    this.records = view.presentation.records ?? this.application.manifest?.records ?? [];
    this.replaceMaps(view);
    this.errorCode = null;
    // A bootstrap/attach invalidates any reply still in flight for the old view.
    this.requestSeq += 1;
    this.queued = false;
    this.inFlight = false;
    this.activeRequest = this.requestSeq;
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    this.emitStatus('ready');
  }

  get snapshot(): PresentedView | null { return this.committedView; }
  get viewState(): ViewState | null { return this.state; }
  get analysisOptions(): AnalysisOptions { return { ...this.analysis }; }
  get analysisId(): string { return `analysis-${this.analysisRevision}`; }
  get events(): readonly ActionLogEntry[] { return this.log; }

  /** A dataset transaction must not query the new Worker with the old view. */
  suspendQueries(suspended: boolean): void {
    if (this.queriesSuspended === suspended) return;
    this.queriesSuspended = suspended;
    if (suspended) {
      this.requestSeq++;
      this.activeRequest = this.requestSeq;
      this.inFlight = false;
      this.queued = false;
      if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    } else if (this.queued) this.request();
  }

  dispatch(action: ViewAction): void {
    const state = this.state;
    if (!state) return;
    const reduction = reduceView(state, this.fractionBp, action, this.context());
    this.state = reduction.state;
    this.fractionBp = reduction.travelFractionBp;
    this.record(action, reduction.reason, reduction.scientific);
    if (['seek', 'selectRecord', 'selectFeature', 'selectRestriction'].includes(action.type)
      && !reduction.reason.includes('unknown')) this.onNavigate?.(reduction.state);
    if (reduction.stopped) this.onStopped?.();
    if (reduction.scientific) this.request(action.type !== 'travelTick');
    else if(action.type!=='travelTick'||reduction.stopped) this.emitStatus(this.inFlight || this.queued ? 'loading' : 'ready');
  }

  travel(elapsedSeconds: number): void { this.dispatch({ type: 'travelTick', elapsedSeconds }); }
  seek(focusBp: number): void { this.dispatch({ type: 'seek', focusBp }); }
  selectFeature(featureId: string): void { this.dispatch({ type: 'selectFeature', featureId }); }
  selectRestriction(restrictionId: string): void { this.dispatch({ type: 'selectRestriction', restrictionId }); }
  selectRecord(recordId: string): void { this.dispatch({ type: 'selectRecord', recordId }); }
  setWindows(detailWindowBp: number, contextWindowBp: number): void {
    this.dispatch({ type: 'setWindows', detailWindowBp, contextWindowBp });
  }
  setPlaying(playing: boolean): void { this.dispatch({ type: 'setPlaying', playing }); }
  /** Playback speed lives in ViewState but has no ViewAction of its own. */
  setTravelSpeed(bpPerSecond: number): void {
    const state = this.state;
    if (!state) return;
    const next = applySettings(state, { travelBpPerSecond: bpPerSecond });
    if (next === state) return;
    this.state = next;
    this.emitStatus('ready');
  }

  setAnalysis(patch: Partial<AnalysisOptions>): void {
    const next = { ...this.analysis, ...patch };
    if (typeof next.orfEnabled !== 'boolean' || ![1, 11].includes(next.orfTableId)
      || next.orfMinLengthNt !== 90) return;
    if (JSON.stringify(next) === JSON.stringify(this.analysis)) return;
    this.analysis = next;
    this.analysisRevision += 1;
    this.request();
  }

  /** Bridge navigation with instance-keyed sequence dedupe (contract :718-:720). */
  applyNavigation(instanceId: string, command: NavigationCommand): boolean {
    if (this.navigationInstance !== instanceId) {
      this.navigationInstance = instanceId;
      this.lastNavCommandSeq = -Infinity;
    }
    if (command.navCommandSeq <= this.lastNavCommandSeq) return false;
    this.lastNavCommandSeq = command.navCommandSeq;
    this.dispatch({ type: 'navigate', command });
    return true;
  }

  /** Force a query for the current state (used after import/restore/worker recovery). */
  refresh(): void { this.request(); }

  async flush(): Promise<void> {
    while (this.inFlight || this.queued || this.timer !== null) {
      await new Promise<void>(resolve => { this.setTimer(() => resolve(), 5); });
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.queued = false;
  }

  private context(): ViewActionContext {
    const records = this.records.length ? this.records : this.application.manifest?.records ?? [];
    return { records, features: this.features, restrictions: this.restrictions };
  }

  private replaceMaps(view: ViewSnapshot | PresentedView): void {
    this.features = new Map();
    for (const feature of view.contextFeatures?.items ?? []) this.features.set(feature.id, feature);
    if (view.selectedFeature) this.features.set(view.selectedFeature.id, view.selectedFeature);
    this.restrictions = new Map();
    for (const hit of view.contextRestrictions?.items ?? []) this.restrictions.set(hit.id, hit);
    if (view.selectedRestriction) this.restrictions.set(view.selectedRestriction.id, view.selectedRestriction);
    // The global ring/track lists cover the whole record; resolving a click there
    // must not depend on the feature happening to fall inside the context window.
    const presentation = (view as { presentation?: { features?: Feature[]; restrictions?: RestrictionHit[] } }).presentation;
    for (const feature of presentation?.features ?? []) if (!this.features.has(feature.id)) this.features.set(feature.id, feature);
    for (const hit of presentation?.restrictions ?? []) if (!this.restrictions.has(hit.id)) this.restrictions.set(hit.id, hit);
  }

  private record(action: ViewAction, reason: string, scientific: boolean): void {
    const state = this.state;
    if (!state) return;
    this.log.push({
      at: this.now(),
      action: action.type,
      reason,
      scientific,
      recordId: state.recordId,
      focusBp: state.focusBp,
      viewRevision: state.viewRevision,
      requestSeq: this.requestSeq,
    });
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
  }

  private differsScientifically(a: ViewState, b: ViewState): boolean {
    for (const field of SCIENTIFIC_FIELDS) if (a[field] !== b[field]) return true;
    return false;
  }

  private request(supersede = true): void {
    if (this.disposed || !this.state) return;
    if (this.queriesSuspended) { this.queued = true; return; }
    this.errorCode = null;
    if (this.inFlight) {
      // Explicit navigation invalidates an old target. Continuous travel can
      // consume a completed intermediate window while the next one is queued;
      // invalidating every tick starves rendering when queries take >1bp time.
      if (supersede) this.requestSeq += 1;
      this.queued = true;
      this.emitStatus('loading');
      return;
    }
    const wait = this.minIntervalMs - (this.now() - this.lastIssueAt);
    if (wait > 0) {
      this.queued = true;
      if (this.timer === null) {
        this.timer = this.setTimer(() => { this.timer = null; if (!this.disposed) this.issue(); }, wait);
      }
      this.emitStatus('loading');
      return;
    }
    this.issue();
  }

  private issue(): void {
    const state = this.state;
    if (!state || this.disposed || this.queriesSuspended) return;
    this.inFlight = true;
    this.queued = false;
    this.lastIssueAt = this.now();
    const seq = ++this.requestSeq;
    this.activeRequest = seq;
    const requested: ViewState = { ...state };
    const bumpRevision = this.committedView === null || this.differsScientifically(requested, this.committedView.state);
    this.emitStatus('loading');
    void this.application.view(requested, { ...this.analysis }, this.analysisId, { bumpRevision, commit: false })
      .then(view => {
        if (this.disposed) return;
        if (seq !== this.requestSeq) return;
        if (view.state.datasetRevision !== this.state?.datasetRevision) return;
        // Playback and the sub-base accumulator are live state, not query data.
        // A pause/speed edit made while the worker ran must survive its reply.
        const live = this.state!;
        view = { ...view, state: { ...view.state, playing: live.playing, travelBpPerSecond: live.travelBpPerSecond } };
        this.committedView = view;
        this.application.acceptView?.(view);
        // The committed window may trail continuous travel. Preserve the live
        // position/fraction rather than moving it back to the requested sample.
        this.state = { ...live, viewRevision: Math.max(live.viewRevision, view.state.viewRevision) };
        this.replaceMaps(view);
        this.records = view.presentation.records ?? this.application.manifest?.records ?? this.records;
        this.errorCode = null;
        this.onCommit(view);
      })
      .catch((error: unknown) => {
        if (this.disposed || seq !== this.requestSeq) return;
        const code = String((error as { message?: string } | null)?.message ?? error);
        if (code !== 'STALE_VIEW') this.errorCode = code;
        this.emitStatus(code === 'STALE_VIEW' ? 'ready' : 'error');
      })
      .finally(() => {
        if (this.activeRequest !== seq) return;
        this.inFlight = false;
        if (this.disposed) return;
        // Retry only an explicit newer intent, never a failed target forever.
        if (this.queued) this.request();
        else this.emitStatus(this.errorCode ? 'error' : 'ready');
      });
  }

  private emitStatus(phase: ViewPhase): void {
    if (!this.onStatus) return;
    const view = this.committedView;
    this.onStatus({
      phase: this.errorCode ? 'error' : phase,
      pending: this.inFlight || this.queued || this.timer !== null,
      errorCode: this.errorCode,
      requestSeq: this.requestSeq,
      committed: view ? {
        datasetRevision: view.state.datasetRevision,
        viewRevision: view.state.viewRevision,
        recordId: view.state.recordId,
        focusBp: view.state.focusBp,
      } : null,
    });
  }
}
