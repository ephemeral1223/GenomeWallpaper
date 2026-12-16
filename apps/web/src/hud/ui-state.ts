/**
 * Pending HUD interaction state (task 07).
 *
 * The committed snapshot owns every scientific value. This record only feeds
 * the controls with what the user asked for (position, windows, speeds, ORF
 * parameters) so a pending request never rewrites the labels of the snapshot
 * that is still on screen (contract: one commit unit, loading instead of mixed
 * data). Selections come from the committed view because the highlight must
 * match the snapshot, not the request.
 */
import type { AnalysisOptions, RecordSummary, ViewState } from '../../../../packages/core/src/index.ts';
import type { HudModel } from '../data/hud-model.ts';
import { defaultSettings, type WallpaperSettings } from '../settings/settings.ts';

export interface HudUiState {
  records: RecordSummary[];
  recordId: string;
  /** Pending focus, 0-based; shown as 1-based in controls. */
  focusBp: number;
  detailWindowBp: number;
  contextWindowBp: number;
  playing: boolean;
  travelBpPerSecond: number;
  rotationDegPerSecond: number;
  orf: AnalysisOptions;
  loading: boolean;
  disconnected: boolean;
  selectedFeatureId: string | null;
  selectedRestrictionId: string | null;
  /** Feature whose original annotation is expanded in the record panel. */
  expandedFeatureId: string | null;
  /** Committed identity, so the console can state what is actually on screen. */
  datasetRevision: string;
  viewRevision: number;
  recordCount: number;
  errorCode: string | null;
  /** Control console dialog; part of the implemented picture, not a later panel. */
  consoleOpen: boolean;
  showGenes: boolean;
  showResistanceAnnotations: boolean;
  showRestrictionSites: boolean;
  /** Live editor settings; the native host remains the persistence authority. */
  settings: WallpaperSettings;
  /** browser, controller or renderer; only a controller may ask the host to change data. */
  hostRole: string;
  nativeAvailable: boolean;
  hostFps?: number | null;
  weStorage?: 'checking' | 'local' | 'session';
  importFeedback?: { state: 'pending' | 'success' | 'error'; fileNames: string[]; recordCount: number; totalBp: number } | null;
}

/** Contract defaults: ORF analysis is off, table 11, 90 nt minimum. */
export const ORF_DEFAULT: AnalysisOptions = { orfEnabled: false, orfTableId: 11, orfMinLengthNt: 90 };

export const UI_LIMITS = {
  detailMin: 8,
  detailMax: 112,
  contextMin: 256,
  contextMax: 65536,
  travelMin: 0,
  travelMax: 1000,
  rotationMin: -90,
  rotationMax: 90,
  orfMinLengthMin: 3,
  orfMinLengthMax: 100000,
} as const;

export interface UiFromModelOptions {
  travelBpPerSecond?: number;
  rotationDegPerSecond?: number;
  orf?: AnalysisOptions;
  loading?: boolean;
  disconnected?: boolean;
}

/** Committed values as the baseline UI state; pending values override them. */
export function uiFromModel(model: HudModel, options: UiFromModelOptions = {}): HudUiState {
  return {
    records: model.records,
    recordId: model.recordId,
    focusBp: Math.max(0, model.focusBase.position1 - 1),
    detailWindowBp: model.detail.lengthBp,
    contextWindowBp: model.context.lengthBp,
    playing: false,
    travelBpPerSecond: options.travelBpPerSecond ?? 12,
    rotationDegPerSecond: options.rotationDegPerSecond ?? 24,
    orf: options.orf ?? { ...ORF_DEFAULT },
    loading: options.loading ?? false,
    disconnected: options.disconnected ?? false,
    selectedFeatureId: null,
    selectedRestrictionId: null,
    expandedFeatureId: null,
    datasetRevision: model.datasetRevision,
    viewRevision: 0,
    recordCount: model.records.length,
    errorCode: null,
    consoleOpen: false,
    showGenes: true,
    showResistanceAnnotations: true,
    showRestrictionSites: true,
    settings: { ...defaultSettings },
    hostRole: 'browser',
    nativeAvailable: false,
  };
}

/** Pending state straight from the controller, without touching the model. */
export function uiFromView(state: ViewState, records: RecordSummary[], extra: Partial<HudUiState> = {}): HudUiState {
  return {
    records,
    recordId: state.recordId,
    focusBp: state.focusBp,
    detailWindowBp: state.detailWindowBp,
    contextWindowBp: state.contextWindowBp,
    playing: extra.playing ?? state.playing,
    travelBpPerSecond: extra.travelBpPerSecond ?? state.travelBpPerSecond,
    rotationDegPerSecond: extra.rotationDegPerSecond ?? 24,
    orf: extra.orf ?? { ...ORF_DEFAULT },
    loading: extra.loading ?? false,
    disconnected: extra.disconnected ?? false,
    selectedFeatureId: state.selectedFeatureId,
    selectedRestrictionId: state.selectedRestrictionId,
    expandedFeatureId: extra.expandedFeatureId ?? null,
    datasetRevision: state.datasetRevision,
    viewRevision: extra.viewRevision ?? state.viewRevision,
    recordCount: extra.recordCount ?? records.length,
    errorCode: extra.errorCode ?? null,
    consoleOpen: extra.consoleOpen ?? false,
    showGenes: extra.showGenes ?? true,
    showResistanceAnnotations: extra.showResistanceAnnotations ?? true,
    showRestrictionSites: extra.showRestrictionSites ?? true,
    settings: extra.settings ?? { ...defaultSettings },
    hostRole: extra.hostRole ?? 'browser',
    nativeAvailable: extra.nativeAvailable ?? false,
    importFeedback: extra.importFeedback ?? null,
    hostFps: extra.hostFps,
    weStorage: extra.weStorage,
  };
}

/** showGenes=false hides gene features only; CDS, regulatory and other annotations stay visible. */
export function featureVisible(feature: { type: string }, ui: Pick<HudUiState, 'showGenes'>): boolean {
  return ui.showGenes || feature.type !== 'gene';
}

/** Clamp a numeric control value; a non-numeric string falls back to `fallback`. */
export function boundedNumber(raw: string, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
