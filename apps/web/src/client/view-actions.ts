/**
 * Single reducer for every scientific view change (task 07).
 *
 * Contract source: docs/interface-contracts.md:397-414. The action set is fixed
 * by the contract; this module only decides what each action does to ViewState.
 *
 * Invariants enforced here:
 * - `viewRevision` increases only when the record, focus, window or selection
 *   changes (contract :11, :411). Camera rotation, hover and play/pause never
 *   touch it.
 * - `selectRecord` starts at focus 0, clears the selection and pauses (:411).
 * - `seek`/`selectFeature`/`selectRestriction`/manual drag pause travel;
 *   `navigate` pauses unless `pauseTravel === false` (:411).
 * - `setWindows` keeps the current playing state (:411).
 * - `travelTick` accumulates fractional bp and only moves the integer focus
 *   (contract :413); linear/unknown records stop at N-1, circular wraps.
 * - Selecting a feature seeks to the 5' base of its biological first drawable
 *   part: start on '+', end-1 on '-' (:412). Unknown part order falls back to
 *   the smallest start and reports `orderKnown: false` so the UI states that
 *   the biological start is undetermined.
 */
import type {
  Feature,
  RecordSummary,
  RestrictionHit,
  ViewState,
} from '../../../../packages/core/src/index.ts';
import { travelFocus } from '../helix/motion.ts';

export type ViewAction =
  | { type: 'selectRecord'; recordId: string }
  | { type: 'navigate'; command: NavigationCommand }
  | { type: 'seek'; focusBp: number }
  | { type: 'selectFeature'; featureId: string }
  | { type: 'selectRestriction'; restrictionId: string }
  | { type: 'setWindows'; detailWindowBp: number; contextWindowBp: number }
  | { type: 'setPlaying'; playing: boolean }
  | { type: 'travelTick'; elapsedSeconds: number };

/** Contract shape of `NavigationCommand` (packages/core/src/types.ts). */
export interface NavigationCommand {
  navCommandSeq: number;
  datasetRevision: string;
  recordId: string;
  focusBp: number;
  selectedFeatureId: string | null;
  selectedRestrictionId: string | null;
  pauseTravel: boolean;
}

export interface ViewActionContext {
  records: readonly RecordSummary[];
  /** Selected/first-page features of the committed snapshot. */
  features: ReadonlyMap<string, Feature>;
  restrictions: ReadonlyMap<string, RestrictionHit>;
}

export interface ViewReduction {
  state: ViewState;
  travelFractionBp: number;
  /** `viewRevision` was incremented: a new scientific query is required. */
  scientific: boolean;
  /** Travel reached the end of a linear/unknown record. */
  stopped: boolean;
  reason: string;
}

export interface FeatureFocus {
  focusBp: number | null;
  partIndex: number | null;
  orderKnown: boolean;
}

export const WINDOW_LIMITS = { detailMin: 8, detailMax: 112, contextMin: 256, contextMax: 65536 } as const;

export function clampFocus(focusBp: number, lengthBp: number): number {
  if (!Number.isFinite(focusBp)) return 0;
  return Math.max(0, Math.min(Math.max(0, lengthBp - 1), Math.trunc(focusBp)));
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function sameState(a: ViewState, b: ViewState): boolean {
  return a.recordId === b.recordId && a.focusBp === b.focusBp && a.detailWindowBp === b.detailWindowBp
    && a.contextWindowBp === b.contextWindowBp && a.selectedFeatureId === b.selectedFeatureId
    && a.selectedRestrictionId === b.selectedRestrictionId && a.playing === b.playing
    && a.travelBpPerSecond === b.travelBpPerSecond;
}

/** Focus target for a selected feature (contract :412). */
export function featureFocus(feature: Feature): FeatureFocus {
  const order = feature.biologicalPartOrder;
  const orderKnown = Array.isArray(order) && order.length > 0;
  const drawable = feature.parts
    .map((part, index) => ({ part, index }))
    .filter(({ part }) => part.end > part.start);
  if (drawable.length === 0) return { focusBp: null, partIndex: null, orderKnown };
  const reverse = feature.strand === '-';
  const entry = (partIndex: number | undefined, byStart: boolean) => {
    if (partIndex !== undefined) {
      const found = drawable.find(candidate => candidate.index === partIndex);
      if (found) return found;
    }
    if (!byStart) return null;
    let best = drawable[0]!;
    for (const candidate of drawable) if (candidate.part.start < best.part.start) best = candidate;
    return best;
  };
  if (orderKnown && order) {
    for (const partIndex of order) {
      const found = entry(partIndex, false);
      if (found) return { focusBp: reverse ? found.part.end - 1 : found.part.start, partIndex: found.index, orderKnown: true };
    }
    return { focusBp: null, partIndex: null, orderKnown: true };
  }
  const fallback = entry(undefined, true);
  if (!fallback) return { focusBp: null, partIndex: null, orderKnown: false };
  return { focusBp: fallback.part.start, partIndex: fallback.index, orderKnown: false };
}

function recordFor(context: ViewActionContext, recordId: string): RecordSummary | null {
  return context.records.find(record => record.id === recordId) ?? null;
}

function unchanged(state: ViewState, travelFractionBp: number, reason: string): ViewReduction {
  return { state, travelFractionBp, scientific: false, stopped: false, reason };
}

function commit(state: ViewState, travelFractionBp: number, reason: string, extra: { stopped?: boolean } = {}): ViewReduction {
  return {
    state: { ...state, viewRevision: state.viewRevision + 1 },
    travelFractionBp,
    scientific: true,
    stopped: extra.stopped ?? false,
    reason,
  };
}

export function reduceView(
  state: ViewState,
  travelFractionBp: number,
  action: ViewAction,
  context: ViewActionContext,
): ViewReduction {
  switch (action.type) {
    case 'setPlaying': {
      if (state.playing === action.playing) return unchanged(state, travelFractionBp, 'playing-unchanged');
      const next: ViewState = { ...state, playing: action.playing };
      return { state: next, travelFractionBp, scientific: false, stopped: false, reason: 'playing' };
    }
    case 'selectRecord': {
      if (action.recordId === state.recordId) return unchanged(state, travelFractionBp, 'record-unchanged');
      const record = recordFor(context, action.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'select-record-unknown');
      const next: ViewState = {
        ...state,
        recordId: record.id,
        focusBp: 0,
        selectedFeatureId: null,
        selectedRestrictionId: null,
        playing: false,
      };
      return commit(next, 0, 'select-record');
    }
    case 'navigate': {
      const command = action.command;
      if (command.datasetRevision !== state.datasetRevision) return unchanged(state, travelFractionBp, 'navigate-other-dataset');
      if (command.recordId !== state.recordId) return unchanged(state, travelFractionBp, 'navigate-other-record');
      const record = recordFor(context, command.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'navigate-unknown-record');
      const next: ViewState = {
        ...state,
        focusBp: clampFocus(command.focusBp, record.lengthBp),
        selectedFeatureId: command.selectedFeatureId,
        selectedRestrictionId: command.selectedRestrictionId,
        playing: command.pauseTravel ? false : state.playing,
      };
      const changed = next.focusBp !== state.focusBp
        || next.selectedFeatureId !== state.selectedFeatureId
        || next.selectedRestrictionId !== state.selectedRestrictionId;
      if (!changed) return { state: next, travelFractionBp: 0, scientific: false, stopped: false, reason: 'navigate-same-view' };
      return commit(next, 0, 'navigate');
    }
    case 'seek': {
      const record = recordFor(context, state.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'seek-unknown-record');
      const focusBp = clampFocus(action.focusBp, record.lengthBp);
      const next: ViewState = { ...state, focusBp, playing: false };
      if (focusBp === state.focusBp) return { state: next, travelFractionBp: 0, scientific: false, stopped: false, reason: 'seek-same' };
      return commit(next, 0, 'seek');
    }
    case 'selectFeature': {
      const feature = context.features.get(action.featureId);
      if (!feature) return unchanged(state, travelFractionBp, 'select-feature-unknown');
      const target = featureFocus(feature);
      const record = recordFor(context, state.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'select-feature-unknown-record');
      const next: ViewState = {
        ...state,
        focusBp: target.focusBp === null ? state.focusBp : clampFocus(target.focusBp, record.lengthBp),
        selectedFeatureId: feature.id,
        selectedRestrictionId: null,
        playing: false,
      };
      const changed = next.focusBp !== state.focusBp
        || next.selectedFeatureId !== state.selectedFeatureId
        || next.selectedRestrictionId !== state.selectedRestrictionId;
      if (!changed) return { state: next, travelFractionBp: 0, scientific: false, stopped: false, reason: 'select-feature-same' };
      return commit(next, 0, target.focusBp === null ? 'select-feature-no-drawable-part' : 'select-feature');
    }
    case 'selectRestriction': {
      const hit = context.restrictions.get(action.restrictionId);
      if (!hit) return unchanged(state, travelFractionBp, 'select-restriction-unknown');
      const record = recordFor(context, state.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'select-restriction-unknown-record');
      const next: ViewState = {
        ...state,
        focusBp: clampFocus(hit.recognitionStart, record.lengthBp),
        selectedFeatureId: null,
        selectedRestrictionId: hit.id,
        playing: false,
      };
      const changed = next.focusBp !== state.focusBp
        || next.selectedFeatureId !== state.selectedFeatureId
        || next.selectedRestrictionId !== state.selectedRestrictionId;
      if (!changed) return { state: next, travelFractionBp: 0, scientific: false, stopped: false, reason: 'select-restriction-same' };
      return commit(next, 0, 'select-restriction');
    }
    case 'setWindows': {
      const record = recordFor(context, state.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'set-windows-unknown-record');
      const detailWindowBp = Math.min(record.lengthBp, clampInt(action.detailWindowBp, WINDOW_LIMITS.detailMin, WINDOW_LIMITS.detailMax, state.detailWindowBp));
      const contextWindowBp = Math.min(record.lengthBp, clampInt(action.contextWindowBp, WINDOW_LIMITS.contextMin, WINDOW_LIMITS.contextMax, state.contextWindowBp));
      const next: ViewState = { ...state, detailWindowBp, contextWindowBp };
      if (detailWindowBp === state.detailWindowBp && contextWindowBp === state.contextWindowBp) {
        return unchanged(next, travelFractionBp, 'set-windows-same');
      }
      return commit(next, travelFractionBp, 'set-windows');
    }
    case 'travelTick': {
      if (!state.playing || !Number.isFinite(action.elapsedSeconds) || action.elapsedSeconds <= 0) {
        return unchanged(state, travelFractionBp, 'travel-idle');
      }
      const record = recordFor(context, state.recordId);
      if (!record) return unchanged(state, travelFractionBp, 'travel-unknown-record');
      const fraction = travelFractionBp + action.elapsedSeconds * state.travelBpPerSecond;
      const steps = Math.floor(fraction);
      if (steps < 1) return { state, travelFractionBp: fraction, scientific: false, stopped: false, reason: 'travel-accumulate' };
      const next = travelFocus(state.focusBp, steps, record.lengthBp, record.topology);
      const remainder = fraction - steps;
      if (next.focusBp === state.focusBp) {
        const stoppedState = next.stopped ? { ...state, playing: false } : state;
        return { state: stoppedState, travelFractionBp: remainder, scientific: false, stopped: next.stopped, reason: 'travel-same' };
      }
      return commit({ ...state, focusBp: next.focusBp, playing: next.stopped ? false : state.playing }, remainder, 'travel', { stopped: next.stopped });
    }
    default:
      return unchanged(state, travelFractionBp, 'unknown-action');
  }
}

/**
 * A setting that maps onto ViewState but has no ViewAction in the closed
 * contract union (interface-contracts :397-405): travel speed is a playback
 * setting, not a navigation command. It still flows through the same state
 * authority, so the next request carries the speed the user sees.
 */
export function applySettings(state: ViewState, settings: { travelBpPerSecond?: number }): ViewState {
  const raw = settings.travelBpPerSecond;
  if (raw === undefined || !Number.isFinite(raw)) return state;
  const speed = Math.min(1000, Math.max(0, raw));
  return speed === state.travelBpPerSecond ? state : { ...state, travelBpPerSecond: speed };
}
export function initialState(snapshot: ViewState): ViewState {
  return { ...snapshot };
}

export { sameState };
