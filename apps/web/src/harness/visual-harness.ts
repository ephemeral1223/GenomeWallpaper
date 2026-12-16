/**
 * Test-only visual harness (task 05): the state a capture run records.
 *
 * `docs/tasks/05-static-hud.md` T05-08 requires the PNG and its JSON to come
 * from one browser run and to carry the real layout rectangles, panel fill
 * status, DOM overflow measurements and font results. This module is the pure
 * shape + builder; `dom-measure.ts` fills the DOM fields in the browser and
 * `scripts/capture-reference.mjs` refuses to accept a state that the page did
 * not submit.
 */
import type { Layout } from '../layout/layout.ts';
import type { Locale } from '../hud/i18n.ts';
import type { TestScenario } from './scenario.ts';
import type { ViewSnapshot, ViewState, Interval } from '@genome-wallpaper/core';
import type { Versions } from './versions.ts';
import { PANEL_BINDINGS, countByStatus, type PanelStatus } from '../hud/panels.ts';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RegionMeasure extends Rect {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  overflowX: boolean;
  overflowY: boolean;
}

/** Real DOM measurements of one rendered page. */
export interface DomMeasure {
  viewport: { width: number; height: number; devicePixelRatio: number };
  document: {
    clientWidth: number;
    clientHeight: number;
    scrollWidth: number;
    scrollHeight: number;
    overflowX: boolean;
    overflowY: boolean;
  };
  regions: Record<string, RegionMeasure>;
  /** Region ids whose scrollable content exceeds their box (may be decoration). */
  overflowing: string[];
  /** Leaf text elements hard-clipped without an ellipsis; must stay empty. */
  clippedText: string[];
  /** Text elements that truncate with an ellipsis instead of hard clipping. */
  ellipsisCount: number;
  regionCount: number;
  /** Rendered per-base rungs; must equal the detail window. */
  baseCount: number;
  rulerLabels: string[];
  fontFloor?: { minBody: number | null; minDetail: number | null; violations: string[] };
}

export interface FontReport {
  ready: boolean;
  families: { family: string; loaded: boolean }[];
}

export interface RenderInfo {
  cssWidth: number; cssHeight: number; renderWidth: number; renderHeight: number;
  deviceScaleFactor: number; effectiveFps: number; drawCount: number;
  /** 'dom' for the V1 static HUD; the WebGL2 chain arrives with task 06. */
  backend: 'dom' | 'webgl2' | 'canvas2d';
  helix?: Record<string, unknown> | undefined;
  sourceFiles?: Array<{ id: string; displayName: string; sha256: string; byteLength: number }> | undefined;
  dpr: number;
  locale: Locale;
  detailWindowBp: number;
  animationTimeMs: number;
  /** User text scale applied to this render. */
  uiScale: number;
  /** Which data source built the model: the demo record or a task-05 fixture. */
  datasetKey: string;
}

export interface CaptureMeta {
  viewport: { width: number; height: number };
  s: number;
  originX: number;
  originY: number;
  E: number;
  wide: boolean;
  dpr: number;
  recordId: string | null;
  datasetRevision: string | null;
  viewRevision: number | null;
  stateReady: boolean;
  fontsReady: boolean;
}

export interface VisualCaptureState {
  schemaVersion: 1;
  state: ViewState;
  diagnosticCodes: string[];
  /** Capture stem this state belongs to; null outside a capture run. */
  stem: string | null;
  capturedAt: string;
  scenario: TestScenario;
  meta: CaptureMeta;
  regions: Record<string, Rect>;
  /** Same rectangles under the contract name used by the task document. */
  layoutRects: Record<string, Rect>;
  panels: Array<{ panelId: string; datasetRevision: string; viewRevision: number;
    recordId: string; focusBp: number; scope: 'global' | 'context' | 'detail' | 'selection';
    intervals: Interval[]; status: 'ready' | 'pending' | 'unavailable' }>;
  panelStatus: { filled: number; placeholder: number; hidden: number };
  panelCount: number;
  render: RenderInfo;
  versions: Versions;
  dom: DomMeasure;
  fonts: FontReport;
}

export interface SnapshotInputs {
  snapshot: ViewSnapshot;
  diagnosticCodes?: string[];
  stem: string | null;
  capturedAt: string;
  scenario: TestScenario;
  layout: Layout;
  datasetRevision: string | null;
  recordId: string | null;
  viewRevision: number | null;
  stateReady: boolean;
  fontsReady: boolean;
  dom: DomMeasure;
  fonts: FontReport;
  render: RenderInfo;
  versions: Versions;
}

function rectsOf(layout: Layout): Record<string, Rect> {
  const regions: Record<string, Rect> = {};
  for (const [id, r] of Object.entries(layout.regions)) {
    regions[id] = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  return regions;
}

/** Pure builder of the capture state; no DOM/global side effects. */
export function buildCaptureState(inputs: SnapshotInputs): VisualCaptureState {
  const regions = rectsOf(inputs.layout);
  return {
    schemaVersion: 1,
    state: { ...inputs.snapshot.state },
    diagnosticCodes: inputs.diagnosticCodes ?? [],
    stem: inputs.stem,
    capturedAt: inputs.capturedAt,
    scenario: inputs.scenario,
    meta: {
      viewport: { width: inputs.layout.viewport.width, height: inputs.layout.viewport.height },
      s: inputs.layout.s,
      originX: inputs.layout.originX,
      originY: inputs.layout.originY,
      E: inputs.layout.E,
      wide: inputs.layout.wide,
      dpr: inputs.scenario.viewport.deviceScaleFactor,
      recordId: inputs.recordId,
      datasetRevision: inputs.datasetRevision,
      viewRevision: inputs.viewRevision,
      stateReady: inputs.stateReady,
      fontsReady: inputs.fontsReady,
    },
    regions,
    layoutRects: Object.fromEntries(Object.entries(inputs.dom.regions).map(([id, r]) => [id, { x: r.x, y: r.y, width: r.width, height: r.height }])),
    panels: PANEL_BINDINGS.map(p => {
      const scope = p.region.startsWith('MAIN_') || p.region === 'LOWER_LEFT' ? 'detail' : p.region === 'LOWER_STATS' ? 'context' : 'global';
      return { panelId: p.id, datasetRevision: inputs.snapshot.state.datasetRevision,
        viewRevision: inputs.snapshot.state.viewRevision, recordId: inputs.snapshot.state.recordId,
        focusBp: inputs.snapshot.state.focusBp, scope,
        intervals: scope === 'detail' ? inputs.snapshot.detail.intervals : scope === 'context' ? inputs.snapshot.contextIntervals : [{ start: 0, end: inputs.snapshot.record.lengthBp }],
        status: !inputs.stateReady ? 'pending' : inputs.dom.regions[p.region] ? 'ready' : 'unavailable' };
    }),
    panelStatus: {
      filled: countByStatus('filled'),
      placeholder: countByStatus('placeholder'),
      hidden: countByStatus('hidden'),
    },
    panelCount: PANEL_BINDINGS.length,
    render: inputs.render,
    versions: inputs.versions,
    dom: inputs.dom,
    fonts: inputs.fonts,
  };
}
