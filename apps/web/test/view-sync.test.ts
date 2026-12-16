// @vitest-environment jsdom
/**
 * Task 07 synchronization contract: one reducer decides every scientific change,
 * travel is throttled to <=10Hz, and a late reply can never overwrite a newer view.
 */
import { expect, test } from 'vitest';
import type { Feature, RecordSummary, RestrictionHit, ViewSnapshot, ViewState } from '../../../packages/core/src/index.ts';
import { featureFocus, initialState, reduceView, type ViewActionContext } from '../src/client/view-actions.ts';
import { ViewController } from '../src/client/view-controller.ts';
import type { PresentedView } from '../src/client/application.ts';
import { uiFromView } from '../src/hud/ui-state.ts';

const RECORD: RecordSummary = {
  id: 'rec1', name: 'pBR322', accession: 'J01749.1', lengthBp: 4361, molecule: 'DNA',
  topology: 'circular', topologySource: 'imported', strandedness: 'unknown',
  annotationStatus: 'provided', sourceFileIds: ['f1'],
};
const LINEAR: RecordSummary = { ...RECORD, id: 'lin', topology: 'linear', lengthBp: 100 };

function state(patch: Partial<ViewState> = {}): ViewState {
  return {
    datasetRevision: 'rev-1', viewRevision: 3, recordId: 'rec1', focusBp: 99,
    detailWindowBp: 56, contextWindowBp: 2048, selectedFeatureId: null,
    selectedRestrictionId: null, playing: false, travelBpPerSecond: 12, ...patch,
  };
}

function feature(patch: Partial<Feature> & { parts: Feature['parts'] }): Feature {
  return {
    id: 'feat1', recordId: 'rec1', type: 'gene', label: 'tet', parentIds: [],
    location: { kind: 'range', start: 0, end: 1 } as Feature['location'], rawLocation: '1..1',
    sourceParts: [], biologicalPartOrder: null, strand: '+', qualifiers: {},
    evidence: 'imported', sourceFileIds: ['f1'], extractionStatus: 'complete',
    diagnosticCodes: [], ...patch,
  } as Feature;
}

function part(start: number, end: number, strand: Feature['strand'] = '+') {
  return { start, end, sourcePartId: 'p' + start, strand, phase: null, partialStart: false, partialEnd: false };
}

function hit(recognitionStart: number, topCutBoundary = recognitionStart + 1): RestrictionHit {
  return { id: 'eco-' + recognitionStart, recordId: 'rec1', enzymeId: 'EcoRI', recognitionStart, recognitionLengthBp: 6, orientation: '+', certainty: 'definite', topCutBoundary, bottomCutBoundary: topCutBoundary + 4, outOfBounds: false };
}

function ctx(features: Feature[] = [], restrictions: RestrictionHit[] = [], records: RecordSummary[] = [RECORD]): ViewActionContext {
  return { records, features: new Map(features.map(f => [f.id, f])), restrictions: new Map(restrictions.map(h => [h.id, h])) };
}

test('selectRecord starts at focus 0, clears the selection and pauses', () => {
  const context = ctx([], [], [RECORD, LINEAR]);
  const before = state({ playing: true, selectedFeatureId: 'feat1' });
  const result = reduceView(before, 0.5, { type: 'selectRecord', recordId: 'lin' }, context);
  expect(result.scientific).toBe(true);
  expect(result.state.recordId).toBe('lin');
  expect(result.state.focusBp).toBe(0);
  expect(result.state.selectedFeatureId).toBeNull();
  expect(result.state.playing).toBe(false);
  expect(result.state.viewRevision).toBe(before.viewRevision + 1);
  const unknown = reduceView(before, 0, { type: 'selectRecord', recordId: 'nope' }, context);
  expect(unknown.scientific).toBe(false);
  expect(unknown.state).toBe(before);
});

test('setWindows keeps playing and clamps both windows to the record', () => {
  const result = reduceView(state({ playing: true }), 0, { type: 'setWindows', detailWindowBp: 999, contextWindowBp: 999999 }, ctx());
  expect(result.state.detailWindowBp).toBe(112);
  expect(result.state.contextWindowBp).toBe(4361);
  expect(result.state.playing).toBe(true);
  expect(result.scientific).toBe(true);
});

test('seek clamps to the record, pauses travel, and does not bump a same-focus view', () => {
  const moved = reduceView(state({ playing: true }), 0, { type: 'seek', focusBp: 99999 }, ctx());
  expect(moved.state.focusBp).toBe(4360);
  expect(moved.state.playing).toBe(false);
  expect(moved.scientific).toBe(true);
  const same = reduceView(state(), 0, { type: 'seek', focusBp: 99 }, ctx());
  expect(same.scientific).toBe(false);
  expect(same.state.viewRevision).toBe(3);
});

test('manual coordinate jumps discard the old sub-base travel phase',()=>{
  const moved=reduceView(state({playing:true}),.9,{type:'seek',focusBp:99},ctx());
  expect(moved.travelFractionBp).toBe(0);
  const next=reduceView({...moved.state,playing:true},moved.travelFractionBp,{type:'travelTick',elapsedSeconds:.05},ctx());
  expect(next.state.focusBp).toBe(99);
  expect(next.travelFractionBp).toBeCloseTo(.6);
});

test('a feature is focused at the 5-prime base of its first biological part', () => {
  const plus = feature({ id: 'plus', parts: [part(100, 160)] as Feature['parts'], biologicalPartOrder: [0] });
  expect(featureFocus(plus)).toEqual({ focusBp: 100, partIndex: 0, orderKnown: true });
  const minusParts = [part(200, 210, '-'), part(300, 360, '-')] as Feature['parts'];
  const minus = feature({ id: 'minus', strand: '-', parts: minusParts, biologicalPartOrder: [1, 0] });
  expect(featureFocus(minus)).toEqual({ focusBp: 359, partIndex: 1, orderKnown: true });
  const selected = reduceView(state(), 0, { type: 'selectFeature', featureId: 'minus' }, ctx([minus]));
  expect(selected.state.focusBp).toBe(359);
  expect(selected.state.selectedFeatureId).toBe('minus');
  expect(selected.state.playing).toBe(false);
});

test('an unknown biological order uses the smallest drawable start and says so', () => {
  const unknown = feature({ id: 'unknown', parts: [part(400, 420), part(50, 80)] as Feature['parts'], biologicalPartOrder: null });
  expect(featureFocus(unknown)).toEqual({ focusBp: 50, partIndex: 1, orderKnown: false });
  const noParts = feature({ id: 'empty', parts: [part(10, 10)] as Feature['parts'], biologicalPartOrder: null });
  const result = reduceView(state(), 0, { type: 'selectFeature', featureId: 'empty' }, ctx([noParts]));
  expect(result.state.focusBp).toBe(99);
  expect(result.state.selectedFeatureId).toBe('empty');
  expect(result.reason).toBe('select-feature-no-drawable-part');
});

test('a restriction hit focuses the recognition start and leaves the cut where science put it', () => {
  const site = hit(500, 501);
  const result = reduceView(state(), 0, { type: 'selectRestriction', restrictionId: site.id }, ctx([], [site]));
  expect(result.state.focusBp).toBe(500);
  expect(result.state.selectedRestrictionId).toBe(site.id);
  expect(site.topCutBoundary).toBe(501);
  expect(result.scientific).toBe(true);
});

test('travel accumulates fractional base pairs and wraps only a circular record', () => {
  const circular = reduceView(state({ playing: true, focusBp: 4300 }), 0, { type: 'travelTick', elapsedSeconds: 15 }, ctx());
  expect(circular.state.focusBp).toBe(119);
  expect(circular.scientific).toBe(true);
  const fractional = reduceView(state({ playing: true }), 0, { type: 'travelTick', elapsedSeconds: 0.05 }, ctx());
  expect(fractional.scientific).toBe(false);
  expect(fractional.travelFractionBp).toBeCloseTo(0.6, 6);
  const linear = reduceView(state({ playing: true, recordId: 'lin', focusBp: 90 }), 0, { type: 'travelTick', elapsedSeconds: 15 }, ctx([], [], [RECORD, LINEAR]));
  expect(linear.state.focusBp).toBe(99);
  expect(linear.stopped).toBe(true);
  expect(linear.state.playing).toBe(false);
  const paused = reduceView(state({ playing: false, focusBp: 4300 }), 0, { type: 'travelTick', elapsedSeconds: 15 }, ctx());
  expect(paused.scientific).toBe(false);
  expect(paused.state.focusBp).toBe(4300);
});

// --- controller: request ordering, throttling and bridge dedupe -----------------

interface FakeCall { state: ViewState; analysis: unknown; analysisId: string; options: { bumpRevision?: boolean } }

function snapshot(state: ViewState, records: RecordSummary[] = [RECORD], extras: Partial<ViewSnapshot> = {}): PresentedView {
  return {
    schemaVersion: 1, state, record: RECORD,
    detail: { start: 0, lengthBp: 1, sequence: 'A' } as unknown as ViewSnapshot['detail'],
    contextIntervals: [], detailStatistics: {}, contextStatistics: {}, contextComposition: {},
    contextFeatures: { total: 0, offset: 0, limit: 1000, items: [] },
    contextRestrictions: { total: 0, offset: 0, limit: 1000, items: [] },
    statisticsTiles: [], selectedFeature: null, selectedRestriction: null,
    selectedTranslations: { status: 'ready', value: [], reasonCode: null },
    globalAnalysis: { status: 'unavailable', value: null, reasonCode: 'NOT_COMPUTED' },
    orfs: { status: 'unavailable', value: null, reasonCode: 'ORF_DISABLED' },
    presentation: { records }, ...extras,
  } as unknown as PresentedView;
}

function fakeApplication() {
  const calls: FakeCall[] = [];
  const resolvers: Array<(value: PresentedView) => void> = [];
  const rejecters: Array<(error: Error) => void> = [];
  const application = {
    manifest: { records: [RECORD] },
    view(viewState: ViewState, analysis: unknown, analysisId: string, options: { bumpRevision?: boolean }) {
      calls.push({ state: { ...viewState }, analysis, analysisId, options });
      return new Promise<PresentedView>((resolve, reject) => { resolvers.push(resolve); rejecters.push(reject); });
    },
  };
  return { application: application as never, calls, resolvers, rejecters };
}

test('a late reply for an older request never overwrites the newer committed view', async () => {
  const fake = fakeApplication();
  const commits: number[] = [];
  const controller = new ViewController({
    application: fake.application,
    onCommit: view => commits.push(view.state.focusBp),
    minIntervalMs: 0,
  });
  controller.attach(snapshot(state({ focusBp: 99 })));
  controller.seek(10);
  controller.seek(20);
  expect(fake.calls.length).toBe(1);
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  fake.resolvers[0]!(snapshot(state({ focusBp: 10, viewRevision: 4 })));
  await settle(); await settle();
  expect(commits).toEqual([]);
  expect(fake.calls.length).toBe(2);
  expect(fake.calls[1]!.state.focusBp).toBe(20);
  fake.resolvers[1]!(snapshot(state({ focusBp: 20, viewRevision: 5 })));
  await settle(); await settle();
  expect(commits).toEqual([20]);
  expect(controller.snapshot?.state.focusBp).toBe(20);
  expect(controller.snapshot?.state.viewRevision).toBe(5);
});

test('travel commits are throttled to the contract cadence', async () => {
  const fake = fakeApplication();
  let clock = 0;
  const timers: Array<{ fn: () => void; at: number }> = [];
  const controller = new ViewController({
    application: fake.application,
    onCommit: () => {},
    minIntervalMs: 100,
    now: () => clock,
    setTimer: (fn, ms) => { timers.push({ fn, at: clock + ms }); return timers.length; },
    clearTimer: () => {},
  });
  controller.attach(snapshot(state({ focusBp: 99, playing: true, viewRevision: 3 })));
  controller.travel(1);
  expect(fake.calls.length).toBe(1);
  fake.resolvers[0]!(snapshot(state({ focusBp: 111, playing: true, viewRevision: 4 })));
  await new Promise(resolve => setTimeout(resolve, 0));
  clock = 10;
  controller.travel(1);
  controller.travel(1);
  expect(fake.calls.length).toBe(1);
  expect(timers.length).toBe(1);
  expect(timers[0]!.at).toBe(100);
  clock = 100;
  timers[0]!.fn();
  expect(fake.calls.length).toBe(2);
  expect(fake.calls[1]!.state.focusBp).toBe(135);
});

test('ORF analysis changes the analysis revision, not the dataset revision', async () => {
  const fake = fakeApplication();
  const controller = new ViewController({ application: fake.application, onCommit: () => {}, minIntervalMs: 0 });
  controller.attach(snapshot(state()));
  controller.setAnalysis({ orfEnabled: true });
  expect(fake.calls.at(-1)!.analysisId).toBe('analysis-1');
  expect(fake.calls.at(-1)!.state.datasetRevision).toBe('rev-1');
  expect(fake.calls.at(-1)!.options.bumpRevision).toBe(false);
});

test('bridge navigation is applied once per instance and sequence number', () => {
  const fake = fakeApplication();
  const controller = new ViewController({ application: fake.application, onCommit: () => {}, minIntervalMs: 0 });
  controller.attach(snapshot(state()));
  const command = { navCommandSeq: 5, datasetRevision: 'rev-1', recordId: 'rec1', focusBp: 120, selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: true };
  expect(controller.applyNavigation('bridge-a', command)).toBe(true);
  expect(controller.viewState?.focusBp).toBe(120);
  expect(controller.applyNavigation('bridge-a', command)).toBe(false);
  expect(controller.applyNavigation('bridge-a', { ...command, navCommandSeq: 4, focusBp: 1 })).toBe(false);
  expect(controller.applyNavigation('bridge-b', { ...command, navCommandSeq: 1, focusBp: 200 })).toBe(true);
  expect(controller.viewState?.focusBp).toBe(200);
});

test('an external dataset revision is refused by the reducer instead of guessed', () => {
  const command = { navCommandSeq: 1, datasetRevision: 'rev-2', recordId: 'rec1', focusBp: 10, selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: false };
  const result = reduceView(state(), 0, { type: 'navigate', command }, ctx());
  expect(result.scientific).toBe(false);
  expect(result.reason).toBe('navigate-other-dataset');
  expect(result.state.focusBp).toBe(99);
});

const settled = () => new Promise(resolve => setTimeout(resolve, 0));

test('dataset transactions suppress old queries and resume only the attached dataset', async () => {
  const fake = fakeApplication();
  const commits: PresentedView[] = [];
  const controller = new ViewController({ application: fake.application, onCommit: view => commits.push(view), minIntervalMs: 0 });
  controller.attach(snapshot(state({ playing: true })));
  controller.travel(.1);
  expect(fake.calls.length).toBe(1);
  controller.suspendQueries(true);
  controller.travel(.1);
  controller.seek(200);
  expect(fake.calls.length).toBe(1);
  fake.resolvers[0]!(snapshot(fake.calls[0]!.state));
  await settled();
  expect(commits).toHaveLength(0);
  controller.attach(snapshot(state({ datasetRevision: 'imported-rev', focusBp: 0, playing: true })));
  controller.suspendQueries(false);
  expect(fake.calls.length).toBe(1);
  controller.travel(.1);
  expect(fake.calls.at(-1)?.state.datasetRevision).toBe('imported-rev');
  fake.resolvers[1]!(snapshot(fake.calls[1]!.state));
  await settled();
  expect(commits.at(-1)?.state.datasetRevision).toBe('imported-rev');
  controller.dispose();
});

test('live playback fields override the committed UI state without changing scientific identity', () => {
  const committed = state({ playing: false, travelBpPerSecond: 12 });
  const ui = uiFromView(committed, [RECORD], { playing: true, travelBpPerSecond: 35 });
  expect(ui.playing).toBe(true);
  expect(ui.travelBpPerSecond).toBe(35);
  expect(ui.focusBp).toBe(committed.focusBp);
  expect(ui.viewRevision).toBe(committed.viewRevision);
});

test('150 committed 100ms ticks preserve the full 180bp, live pause and speed', async () => {
  const fake = fakeApplication();
  const statuses: Array<{ pending: boolean }> = [];
  const controller = new ViewController({ application: fake.application, onCommit: () => {}, onStatus: status => statuses.push(status), minIntervalMs: 0 });
  controller.attach(snapshot(state({ focusBp: 0, playing: true, travelBpPerSecond: 12 })));
  for (let i = 0; i < 150; i++) {
    controller.travel(.1);
    const index = fake.calls.length - 1;
    fake.resolvers[index]!(snapshot(fake.calls[index]!.state));
    await settled();
  }
  expect(controller.viewState?.focusBp).toBe(180);
  controller.travel(.1);
  const index = fake.calls.length - 1;
  controller.setPlaying(false);
  controller.setTravelSpeed(35);
  fake.resolvers[index]!(snapshot(fake.calls[index]!.state));
  await settled();
  expect(controller.viewState?.playing).toBe(false);
  expect(controller.viewState?.travelBpPerSecond).toBe(35);
  expect(statuses.at(-1)?.pending).toBe(false);
  controller.dispose();
});

test('slow travel queries commit progress without rewinding the newer live position', async () => {
  const fake=fakeApplication(),commits:number[]=[];
  const controller=new ViewController({application:fake.application,onCommit:v=>commits.push(v.state.focusBp),minIntervalMs:0});
  controller.attach(snapshot(state({focusBp:99,playing:true,travelBpPerSecond:12})));
  controller.travel(.1); // query100
  controller.travel(.4); // live105 while the first window is still pending
  expect(controller.viewState?.focusBp).toBe(105);
  fake.resolvers[0]!(snapshot(fake.calls[0]!.state));await settled();
  expect(commits).toEqual([100]);
  expect(controller.viewState?.focusBp).toBe(105);
  expect(fake.calls[1]!.state.focusBp).toBe(105);
  controller.travel(.1);
  fake.resolvers[1]!(snapshot(fake.calls[1]!.state));await settled();
  expect(commits).toEqual([100,105]);
  expect(controller.viewState?.focusBp).toBe(106);
  controller.dispose();
});

test('failed targets stop; stale errors and finally cannot affect an attached generation', async () => {
  const fake = fakeApplication();
  const statuses: Array<{ errorCode: string | null; pending: boolean }> = [];
  const controller = new ViewController({ application: fake.application, onCommit: () => {}, onStatus: status => statuses.push(status), minIntervalMs: 0 });
  controller.attach(snapshot(state()));
  controller.seek(10);
  fake.rejecters[0]!(Error('QUERY_FAILED'));
  await settled();
  expect(fake.calls.length).toBe(1);
  expect(statuses.at(-1)).toMatchObject({ errorCode: 'QUERY_FAILED', pending: false });
  controller.seek(20);
  controller.attach(snapshot(state({ focusBp: 100 })));
  controller.seek(30);
  fake.rejecters[1]!(Error('OLD_ERROR'));
  await settled();
  expect(statuses.at(-1)?.errorCode).toBe(null);
  expect(statuses.at(-1)?.pending).toBe(true);
  controller.seek(40);
  expect(fake.calls.length).toBe(3);
  fake.resolvers[2]!(snapshot(fake.calls[2]!.state));
  await settled();
  fake.resolvers[3]!(snapshot(fake.calls[3]!.state));
  await settled();
  expect(controller.snapshot?.state.focusBp).toBe(40);
  controller.dispose();
});
