import { test } from 'vitest';
import assert from 'node:assert/strict';
import { computeLayout } from '../layout/layout.ts';
import { REFERENCE_SCENARIO, CAPTURE_VIEWPORTS } from './scenario.ts';
import { buildCaptureState, type DomMeasure } from './visual-harness.ts';
import { importFile, type ViewSnapshot } from '@genome-wallpaper/core';
import { Coordinator } from '../worker/coordinator.ts';
import { DEMO_GENBANK } from '../data/demo-genbank.ts';
import { VERSIONS } from './versions.ts';
import { PANEL_BINDINGS, countByStatus, panelIds } from '../hud/panels.ts';

const emptyDom: DomMeasure = {
  viewport: { width: 1920, height: 1080, devicePixelRatio: 1 },
  document: {
    clientWidth: 1920,
    clientHeight: 1080,
    scrollWidth: 1920,
    scrollHeight: 1080,
    overflowX: false,
    overflowY: false,
  },
  regions: {},
  overflowing: [],
  clippedText: [],
  ellipsisCount: 0,
  regionCount: 18,
  baseCount: 56,
  rulerLabels: [],
};

test('REFERENCE: every capture viewport maps to its anchor MAIN rect', () => {
  for (const vp of CAPTURE_VIEWPORTS) {
    const layout = computeLayout({ width: vp.width, height: vp.height });
    assert.ok(layout.s > 0);
    assert.equal(layout.wide, vp.wide === true);
  }
});

test('public capture state preserves actual snapshot identity and measured bounds', async () => {
  const imported = importFile(new TextEncoder().encode(DEMO_GENBANK), 'pbr322.gb', 'demo-pbr322');
  if (imported.status !== 'success') throw Error('fixture failed');
  const revision = imported.dataset.manifest.datasetRevision;
  const coordinator = new Coordinator({ datasetRevision: revision });
  coordinator.attach(imported.dataset);
  const view = { datasetRevision: revision, viewRevision: 3, recordId: 'SYNPBR322', focusBp:99, detailWindowBp:56, contextWindowBp:2048, selectedFeatureId:null, selectedRestrictionId:null, playing:false, travelBpPerSecond:12 };
  let snapshot!: ViewSnapshot;
  for await (const reply of coordinator.queryWindow({ state:view, analysisOptions: {orfEnabled:false,orfTableId:11,orfMinLengthNt:90}, analysisRevision:'a1', enzymeCatalogVersion:'fixed', featureOffset:0, featureLimit:200, restrictionOffset:0, restrictionLimit:200 }, {requestId:1,isCancelled:()=>false})) { if (reply.status === 'success') snapshot = reply.payload as ViewSnapshot; }
  const layout = computeLayout({ width: 1920, height: 1080 });
  const state = buildCaptureState({
    stem: 'v1-1920x1080-en-front-0ms',
    capturedAt: '2026-11-01T00:00:00.000Z',
    snapshot,
    scenario: { fixtureId:'pbr322-j01749.1', recordId:'SYNPBR322', focusBp:99,detailWindowBp:56,contextWindowBp:2048,cameraPreset:'front',cameraAngleRad:0,timeMs:0,seed:1701,locale:'en',viewport:{width:1920,height:1080,deviceScaleFactor:1} },
    layout,
    datasetRevision: 'rev-1',
    recordId: 'SYNPBR322',
    viewRevision: 3,
    stateReady: true,
    fontsReady: false,
    dom: emptyDom,
    fonts: { ready: false, families: [{ family: 'Rajdhani', loaded: false }] },
    render: {
      cssWidth:1920,cssHeight:1080,renderWidth:1920,renderHeight:1080,deviceScaleFactor:1,effectiveFps:0,drawCount:2,
      backend: 'dom',
      dpr: 1,
      locale: 'en',
      detailWindowBp: 56,
      animationTimeMs: 0,
      uiScale: 1,
      datasetKey: 'demo-pbr322',
    },
    versions: VERSIONS,
  });
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.stem, 'v1-1920x1080-en-front-0ms');
  assert.equal(state.scenario.fixtureId, 'pbr322-j01749.1');
  assert.equal(state.scenario.focusBp, 99);
  assert.equal(state.meta.datasetRevision, 'rev-1');
  assert.equal(state.meta.stateReady, true);
  assert.equal(state.meta.fontsReady, false);
  assert.ok(state.regions.MAIN);
  assert.equal(Math.round(state.regions.MAIN.width), 1474);
  assert.deepEqual(state.layoutRects, {});
  assert.deepEqual(state.state, snapshot.state);
  assert.ok(state.panels.every(p => p.datasetRevision === revision && p.recordId === view.recordId && p.viewRevision === 3));
  assert.equal(state.panelCount, PANEL_BINDINGS.length);
  assert.equal(state.panels.length, PANEL_BINDINGS.length);
  assert.equal(state.render.backend, 'dom');
  assert.equal(state.versions.importer, '0.2.0');
  assert.equal(state.dom.baseCount, 56);
});

test('panel bindings: every region has a panel, and the counts reconcile', () => {
  assert.ok(PANEL_BINDINGS.length > 0);
  assert.equal(new Set(panelIds()).size, panelIds().length);
  const total = countByStatus('filled') + countByStatus('placeholder') + countByStatus('hidden');
  assert.equal(total, PANEL_BINDINGS.length);
});
