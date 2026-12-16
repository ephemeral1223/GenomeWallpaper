/** Production bootstrap: one Application -> ViewController -> committed snapshot -> HUD. */
import { Application, type PresentedView } from './client/application.ts';
import { ViewController } from './client/view-controller.ts';
import { IndexedDBStore } from './store/indexed-db.ts';
import { InMemoryStore } from './store/in-memory.ts';
import { WeLocalStore } from './store/we-local.ts';
import { startBridge, startBridgeFromSearch, type BridgeBoot, type BridgeBootOptions } from './bridge/boot.ts';
import { WePropertyAdapter, parseGeneralFps, parseWePatch, type WeEvent } from './settings/we-adapter.ts';
import { applySettingsPatch, defaultSettings, effectiveTargetFps, hudLocale, loadPreviewSettings, sanitizeSettings, savePreviewSettings, type WallpaperSettings } from './settings/settings.ts';
import { NativeHostClient, DesktopControlsReporter, webViewBridge, type HostStatePayload, type PausePayload } from './host/native-host.ts';
import { importNativeDataset } from './host/native-import.ts';
import { chooseBrowserFiles,readBrowserSources } from './host/browser-import.ts';
import type { BridgeViewData } from './bridge/load.ts';
import { DEMO_GENBANK } from './data/demo-genbank.ts';
import { UNANNOTATED_FASTA, UNANNOTATED_FILENAME, UNANNOTATED_SOURCE_ID } from './data/unannotated-fasta.ts';
import type { HudModel } from './data/hud-model.ts';
import { REFERENCE_SCENARIO, type TestScenario } from './harness/scenario.ts';
import { measureDom, measureFonts, FONT_FAMILIES } from './harness/dom-measure.ts';
import { buildCaptureState, type VisualCaptureState } from './harness/visual-harness.ts';
import { VERSIONS } from './harness/versions.ts';
import { PANEL_BINDINGS } from './hud/panels.ts';
import { clampUiScale, computeLayout, renderHud, type RenderedHud } from './hud/render-hud.ts';
import { bindInteractions, type Interactions } from './hud/interactions.ts';
import { uiFromView, type HudUiState } from './hud/ui-state.ts';
import { normalizeBottomInsetRatio, type Layout, type RegionId } from './layout/layout.ts';
import { detailWindowBpFor } from './layout/detail-window.ts';
import { fonts } from './theme/tokens.ts';
import { fitPanelCapacity } from './hud/capacity.ts';
import type { Locale } from './hud/i18n.ts';
import { HelixExperience } from './helix/experience.ts';
import { applyColorTheme } from './theme/color-theme.ts';
import { RulerTransition } from './hud/ruler-transition.ts';
import { syncConsole } from './ui/page-dialog.ts';

const search = new URLSearchParams(window.location.search);
/** Registered before anything else so no WE property event is lost (contract §4). */
const weAdapter = new WePropertyAdapter(window);
const isWeHost = !webViewBridge() && (document.documentElement.dataset.host === 'we' || (window as unknown as { wallpaperPropertyType?: string }).wallpaperPropertyType === 'web');
function previewStorage(): Storage | null { try { return window.localStorage; } catch { return null; } }
let settings: WallpaperSettings = isWeHost || webViewBridge() ? { ...defaultSettings } : loadPreviewSettings(previewStorage()).settings;
let hostFps: number | null = null;
let hostPaused = false;
let hostRole = 'browser';
let nativeAvailable = false;
let hostDisplayId = 'primary';
let desktopBottomInsetRatio = 0;
let nativePaused = false;
const nativePauseReasons = new Set<string>();
let settingsWrite = 0;
let settingsQueue = Promise.resolve();
let persistedSettings = settings;
let appliedAutoTravel = settings.autoTravel;
const nativeHost = webViewBridge() ? new NativeHostClient(webViewBridge()!, { onHostState: applyHostState, onPause: applyHostPause,onOpenDashboard:()=>applyUiPatch({consoleOpen:true}) }) : null;
const desktopControls=new DesktopControlsReporter(controls=>{void nativeHost?.request('desktopControls',{controls}).catch(()=>{});});
let root: HTMLElement | null = null;
let current: RenderedHud | null = null;
let committed: PresentedView | null = null;
let bridge: BridgeBoot | null = null;
let locale: Locale = search.has('lang') ? initialLocale(window.location.search) : hudLocale(settings);
let uiScale = search.has('uiscale') ? uiScaleFrom(window.location.search) : clampUiScale(settings.uiScale);
let detailOverride = detailOverrideFrom(window.location.search);
// Synthetic scenarios are available only in the non-shipped capture wrapper.
let datasetKey = captureEnabled() ? datasetFrom(window.location.search).key : 'demo-pbr322';
let generation = 0;
let pendingRender: Promise<void> = Promise.resolve();
let loadedKey = '';
let stateReady = false;
let fontsReady = false;
let paintedFrames = 0;
let helix: HelixExperience | null = null;
let interactions: Interactions | null = null;
let ui: HudUiState | null = null;
let frozenScene = captureEnabled();
let loading = false;
let importing = false;
let importFeedback: HudUiState['importFeedback'] = null;
let loadingNoticeTimer: ReturnType<typeof setTimeout> | null = null;
const rulerTransition = new RulerTransition();
let disconnected = false;
let lastError: string | null = null;
let consoleOpen = search.get('console') === '1' || search.get('console') === 'open';
let consoleVisibilityOnly = false;
let expandedFeatureId: string | null = null;
let motionRotation = settings.rotationDegPerSecond;
const diagnostics = new Set<string>();
let scenario: TestScenario = {
  fixtureId: datasetKey === 'demo-pbr322' ? REFERENCE_SCENARIO.fixtureId : datasetKey,
  recordId: datasetKey === 'fixture-unannotated-400' ? 'seq1' : 'SYNPBR322',
  focusBp: 99, detailWindowBp: 56, contextWindowBp: 2048,
  cameraPreset: 'front', cameraAngleRad: 0, timeMs: 0, seed: 1701,
  locale: locale === 'zh' ? 'zh-CN' : 'en',
  viewport: { width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio || 1 },
};
let weStorage: 'checking' | 'local' | 'session' = 'checking';
const application = new Application(search.has('bridge') || nativeHost ? new InMemoryStore() : isWeHost ? new WeLocalStore(persistent => {
  weStorage = persistent ? 'local' : 'session';
  if (committed) repaint();
}) : new IndexedDBStore({ dbName: captureEnabled() ? 'genome-wallpaper-capture' : 'genome-wallpaper' }), undefined, status);
const controller = new ViewController({
  application,
  onCommit: view => commitView(view),
  onStatus: info => {
    if (info.errorCode && info.errorCode !== 'STALE_VIEW') lastError = info.errorCode;
    const next = info.phase === 'loading' && info.pending;
    if (next !== loading) { loading = next; setLoading(next); }
    if (committed) { ui = composeUi(); applyMotion(); }
  },
  onNavigate: state => {
    helix?.resetTravelOffset();
    if (nativeHost && nativeAvailable && hostRole === 'controller') {
      void nativeHost.request('navigate', { datasetRevision: state.datasetRevision, recordId: state.recordId, focusBp: state.focusBp, selectedFeatureId: state.selectedFeatureId, selectedRestrictionId: state.selectedRestrictionId, pauseTravel: !state.playing }).catch(error => status(error.code ?? 'NAVIGATION_FAILED'));
    }
  },
  onStopped: () => { helix?.setMotion({ playing: false }); controller.setPlaying(false); },
});

function status(code: string): void {
  if (code) diagnostics.add(code);
  let notice = document.getElementById('connection-status');
  if (!notice) { notice = document.createElement('div'); notice.id = 'connection-status'; notice.style.cssText = 'position:fixed;bottom:3px;left:8px;color:#9ac;font:12px monospace;z-index:100'; document.body.append(notice); }
  notice.textContent = !code || code === 'WORKER_RECOVERED' ? '' : (locale === 'zh' ? (code === 'WORKER_RECOVERING' ? '正在恢复数据…' : '数据加载未完成；已保留上次画面。') : (code === 'WORKER_RECOVERING' ? 'Recovering data…' : 'Data unavailable; retaining the previous view.'));
  if (code === 'WORKER_RECOVERED' && application.snapshot) { committed = application.snapshot; controller.attach(application.snapshot); paint(); }
}

function setLoading(active: boolean): void {
  document.documentElement.setAttribute('data-loading', active ? 'true' : 'false');
  if (active) {
    // Keep the previous complete snapshot during fast travel queries. A visible
    // notice is useful only when a request actually takes time to finish.
    if (loadingNoticeTimer === null) loadingNoticeTimer = setTimeout(() => {
      loadingNoticeTimer = null;
      if (!loading && !importing) return;
      let notice = document.getElementById('connection-status');
      if (!notice) { notice = document.createElement('div'); notice.id = 'connection-status'; notice.style.cssText = 'position:fixed;bottom:3px;left:8px;color:#9ac;font:12px monospace;z-index:100'; document.body.append(notice); }
      notice.textContent = locale === 'zh' ? '加载中…' : 'Loading…';
    }, 250);
    return;
  }
  if (loadingNoticeTimer !== null) clearTimeout(loadingNoticeTimer);
  loadingNoticeTimer = null;
  let notice = document.getElementById('connection-status');
  if (!notice) return;
  if (!lastError && !disconnected) notice.textContent = '';
  else if (disconnected) notice.textContent = locale === 'zh' ? '桥已断连' : 'Bridge disconnected';
  else notice.textContent = locale === 'zh' ? '数据加载未完成；已保留上次画面。' : 'Data unavailable; retaining the previous view.';
}

function composeUi(): HudUiState {
  const view = committed!;
  // Panels describe the committed snapshot; playback settings are live editor state.
  const live = controller.viewState;
  const state = view.state;
  return uiFromView(state, view.presentation.records, {
    playing: live?.playing ?? state.playing,
    travelBpPerSecond: live?.travelBpPerSecond ?? state.travelBpPerSecond,
    rotationDegPerSecond: motionRotation,
    showGenes: settings.showGenes,
    showResistanceAnnotations: settings.showResistanceAnnotations,
    showRestrictionSites: settings.showRestrictionSites,
    orf: controller.analysisOptions,
    loading,
    disconnected,
    expandedFeatureId,
    viewRevision: view.state.viewRevision,
    recordCount: view.presentation.records.length,
    errorCode: lastError,
    consoleOpen,
    settings,
    hostRole: isWeHost ? 'we' : bridge ? 'bridge' : hostRole,
    nativeAvailable,
    importFeedback,
    hostFps,
    weStorage: isWeHost ? weStorage : undefined,
  });
}

function applyUiPatch(patch: Partial<HudUiState>): void {
  consoleVisibilityOnly = Object.keys(patch).length === 1 && patch.consoleOpen !== undefined;
  if (patch.consoleOpen !== undefined) consoleOpen = patch.consoleOpen;
  if (patch.expandedFeatureId !== undefined) expandedFeatureId = patch.expandedFeatureId;
  if (patch.rotationDegPerSecond !== undefined) motionRotation = patch.rotationDegPerSecond;
  if (patch.travelBpPerSecond !== undefined) controller.setTravelSpeed(patch.travelBpPerSecond);
  if (patch.orf !== undefined) controller.setAnalysis(patch.orf);
  if (patch.playing !== undefined) controller.setPlaying(patch.playing);
  if (patch.errorCode !== undefined) lastError = patch.errorCode;
  if (patch.disconnected !== undefined) disconnected = patch.disconnected;
  if (committed) ui = composeUi();
  if (patch.consoleOpen !== undefined && current) syncConsole(current.root, patch.consoleOpen);
  applyMotion();
}

function applyMotion(): void {
  if (!helix || !ui) return;
  helix.setMotion({ travelBpPerSecond: ui.travelBpPerSecond, rotationDegPerSecond: ui.rotationDegPerSecond, playing: ui.playing });
}

function computeHudLayout(): Layout {
  return computeLayout(scenario.viewport, {edgeToEdge:true,bottomInsetRatio:desktopBottomInsetRatio});
}

/** Resolves the two scientific windows from settings, with harness overrides winning in capture mode. */
function desiredWindows(recordLengthBp: number): { detailWindowBp: number; contextWindowBp: number } {
  const layout = computeHudLayout();
  const explicitBp = detailOverride ?? (settings.detailSizing === 'fixed' ? settings.detailWindowBp : null);
  const detailWindowBp = detailWindowBpFor(layout, { explicitBp, mode: settings.detailSizing, fixedBp: settings.detailWindowBp, recordLengthBp });
  const contextWindowBp = Math.min(recordLengthBp, frozenScene ? scenario.contextWindowBp : settings.contextWindowBp);
  return { detailWindowBp, contextWindowBp };
}

/** Applies the resolved settings to locale, scale, colour, playback and frame budget. */
function applySettings(): void {
  if (!search.has('lang')) locale = hudLocale(settings);
  if (!search.has('uiscale')) uiScale = clampUiScale(settings.uiScale);
  motionRotation = settings.rotationDegPerSecond;
  applyColorTheme(settings.primaryColor);
  const state = controller.viewState;
  if (state && appliedAutoTravel !== settings.autoTravel) controller.setPlaying(settings.autoTravel);
  appliedAutoTravel = settings.autoTravel;
  if (state && state.travelBpPerSecond !== settings.travelBpPerSecond) controller.setTravelSpeed(settings.travelBpPerSecond);
  if (helix) {
    helix.configure({ quality: settings.quality, labelDensity: settings.labelDensity, primaryColor: settings.primaryColor });
    helix.setFrameBudget(effectiveTargetFps(settings.targetFps, hostFps));
    if (!frozenScene) helix.setMotion({ travelBpPerSecond: settings.travelBpPerSecond, rotationDegPerSecond: settings.rotationDegPerSecond, playing: controller.viewState?.playing ?? settings.autoTravel });
  }
  if (!frozenScene && committed && state) {
    const desired = desiredWindows(committed.record.lengthBp);
    if (state.detailWindowBp !== desired.detailWindowBp || state.contextWindowBp !== desired.contextWindowBp) controller.setWindows(desired.detailWindowBp, desired.contextWindowBp);
  }
  if (committed && root) paint();
}

function applyHostState(payload: HostStatePayload): void {
  const role = payload.role ?? payload.mode;
  if (role === 'controller' || role === 'renderer') hostRole = role;
  nativeAvailable = hostRole === 'controller' && payload.nativeAvailable === true;
  if (typeof payload.displayId === 'string' && payload.displayId) hostDisplayId = payload.displayId;
  if (hostRole === 'renderer' && payload.desktopInsets !== undefined) desktopBottomInsetRatio = normalizeBottomInsetRatio(payload.desktopInsets?.bottomRatio);
  if (hostRole === 'controller') desktopBottomInsetRatio = 0;
  if (payload.settings !== undefined && payload.settings !== null) {
    const result = sanitizeSettings(payload.settings);
    settings = result.settings;
    persistedSettings = settings;
    if (result.issues.length) { lastError = 'SETTINGS_VALUE_INVALID'; diagnostics.add(lastError); }
    applySettings();
    return;
  }
  if (committed) repaint();
}

function applyHostPause(payload: PausePayload): void {
  nativePaused = payload.isPaused;
  if (payload.isPaused) nativePauseReasons.add(payload.reason); else nativePauseReasons.delete(payload.reason);
  nativePaused = nativePauseReasons.size > 0;
  helix?.pause('native:' + payload.reason, payload.isPaused);
  if (committed) repaint();
}

/** One settings entry point: validate, apply, then let the host persist the accepted patch. */
function updateSettings(patch: Partial<WallpaperSettings>, persist = true): void {
  if (patch.locale !== undefined && search.has('lang')) {
    search.delete('lang');
    const url = new URL(window.location.href); url.searchParams.delete('lang');
    window.history.replaceState(null, '', url);
  }
  const result = applySettingsPatch(settings, patch);
  settings = result.settings;
  if (result.issues.length) { lastError = 'SETTINGS_VALUE_INVALID'; diagnostics.add(lastError); }
  applySettings();
  if (persist && nativeHost && hostRole === 'controller' && nativeAvailable) {
    const ticket = ++settingsWrite;
    const displayId = hostDisplayId;
    settingsQueue = settingsQueue.then(async () => {
      const raw = await nativeHost.saveSettings(displayId, patch);
      const saved = sanitizeSettings(raw);
      if (saved.issues.length) throw Error('SETTINGS_VALUE_INVALID');
      persistedSettings = saved.settings;
      if (ticket !== settingsWrite) return;
      settings = saved.settings;
      applySettings();
    }).catch(() => {
      if (ticket !== settingsWrite) return;
      settings = persistedSettings;
      lastError = 'SETTINGS_SAVE_FAILED';
      diagnostics.add(lastError);
      applySettings();
    });
    return;
  }
  if (persist && !isWeHost && hostRole === 'browser') savePreviewSettings(previewStorage(), patch);
}

/** Each host uses its own source picker and persistence authority. */
async function importFiles(): Promise<void> {
  const browserAllowed=!nativeHost&&!bridge&&(isWeHost||hostRole==='browser');
  if (importing || (!browserAllowed&&(!nativeHost||!nativeAvailable||hostRole!=='controller'))) return;
  const browserFiles=browserAllowed?await chooseBrowserFiles():null;
  if(browserFiles&&!browserFiles.length)return;
  if(importing)return;
  importing = true;
  const previousFeedback = importFeedback;
  importFeedback = { state: 'pending', fileNames: browserFiles?.map(file => file.name) ?? [], recordCount: 0, totalBp: 0 };
  helix?.pause('import', true);
  controller.suspendQueries(true);
  let selectionId: string | null = null;
  loading = true; setLoading(true);
  if (committed) repaint();
  try {
    if(browserFiles){
      await application.import(await readBrowserSources(browserFiles));
      loadedKey='browser-import';datasetKey='browser-import';
    }else{
    const selection = await nativeHost!.selectFiles();
    selectionId = selection.selectionId;
    if (!selectionId || selection.files.length === 0) { importFeedback = previousFeedback; return; }
    importFeedback.fileNames = selection.files.map(file => file.displayName);
    const files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }> = [];
    for (const file of selection.files) files.push({ sourceFileId: file.sourceFileId, displayName: file.displayName, bytes: await nativeHost!.readAllSourceFile(selectionId, file) });
    await importNativeDataset(application, nativeHost!, files);
    }
    await schedule(false);
    const records = application.manifest!.records;
    importFeedback = { state: 'success', fileNames: importFeedback.fileNames, recordCount: records.length, totalBp: records.reduce((sum, record) => sum + record.lengthBp, 0) };
  } catch (error) {
    importFeedback = { ...importFeedback!, state: 'error' };
    const code = (error as { code?: unknown }).code;
    lastError = typeof code === 'string' ? code : error instanceof Error ? error.message : 'IMPORT_FAILED';
    diagnostics.add(lastError);
    if (committed) repaint(); else status(lastError);
  } finally {
    importing = false;
    controller.suspendQueries(false);
    helix?.pause('import', false);
    loading = false; setLoading(false);
    if (committed) repaint();
    if (selectionId) void nativeHost!.releaseSelection(selectionId).catch(() => {});
  }
}

function paint(): void {
  if (!root || !committed) return;
  consoleVisibilityOnly = false;
  if (!helix && (typeof WebGL2RenderingContext !== 'undefined' || typeof CanvasRenderingContext2D !== 'undefined')) {
    helix = new HelixExperience(focus => travelTo(focus), status, elapsed => { if (!frozenScene) controller.travel(elapsed); }, undefined, playing => { controller.setPlaying(playing); repaint(); }, offset => rulerTransition.frame(offset));
    helix.setFrameBudget(effectiveTargetFps(settings.targetFps, hostFps));
    helix.pause('host', hostPaused);
    for (const reason of nativePauseReasons) helix.pause('native:' + reason, true);
  }
  ui = composeUi();
  if (frozenScene) helix?.freeze(scenario.cameraAngleRad, scenario.timeMs, scenario.seed);
  if (helix && !frozenScene) applyMotion();
  current = renderHud(root, { model: committed.presentation, layout: computeHudLayout(), locale, uiScale, ui });
  rulerTransition.update(current.root, committed, ui.playing && !frozenScene && !helix?.motionState().paused);
  if (helix) helix.bind(current.root, committed, current.layout, locale);
  if(hostRole==='renderer'&&nativeHost)desktopControls.update(current.root,`${locale}:${uiScale}:${current.layout.s}:${current.layout.regions.PAGE.height}:${scenario.viewport.width}:${scenario.viewport.height}:${document.fonts?.status}`,window.innerWidth,window.innerHeight);
  syncConsole(current.root, ui.consoleOpen);
  const rendered = current;
  if(document.fonts?.status==='loading')void document.fonts.ready.then(() => { if (current === rendered) fitPanelCapacity(rendered.root, locale); });
  paintedFrames++;
}

function repaint(): void {
  if(consoleVisibilityOnly){consoleVisibilityOnly=false;return;}
  paint();
}

function commitView(view: PresentedView): void {
  committed = view;
  lastError = null;
  scenario = { ...scenario, recordId: view.state.recordId, focusBp: view.state.focusBp, detailWindowBp: view.state.detailWindowBp, contextWindowBp: view.state.contextWindowBp, locale: locale === 'zh' ? 'zh-CN' : 'en' };
  loading = false;
  setLoading(false);
  paint();
  stateReady = true;
  document.documentElement.setAttribute('data-ready', 'true');
}

export function initialLocale(value: string): Locale { return new URLSearchParams(value).get('lang') === 'zh' ? 'zh' : 'en'; }
export function datasetFrom(value: string): { key: string } { const dataset = new URLSearchParams(value).get('dataset'); return { key: dataset === 'unannotated' ? 'fixture-unannotated-400' : dataset === 'dense' ? 'fixture-dense' : 'demo-pbr322' }; }
export function detailOverrideFrom(value: string): number | null { const raw = new URLSearchParams(value).get('detail'); const n = raw === null ? NaN : Number(raw); return Number.isFinite(n) ? n : null; }
export function uiScaleFrom(value: string): number { const raw = new URLSearchParams(value).get('uiscale'); return raw === null ? 1 : clampUiScale(Number(raw)); }
export function captureEnabled(): boolean { return document.documentElement.getAttribute('data-capture') === 'true'; }
export function currentModel(): HudModel { if (!committed) throw Error('VIEW_PENDING'); return committed.presentation; }
export function currentRects(): RenderedHud['rects'] | null { return current?.rects ?? null; }
export function currentScenario(): TestScenario { return { ...structuredClone(scenario), viewport: { ...scenario.viewport, deviceScaleFactor: window.devicePixelRatio || 1 } }; }
export function currentUiScale(): number { return uiScale; }
export function currentDatasetKey(): string { return datasetKey; }
export function panelRegions(): RegionId[] { return PANEL_BINDINGS.map(p => p.region); }

async function fixture(): Promise<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }> {
  if (datasetKey === 'helix-boundaries-v1') {
    const response = await fetch('./fixtures/helix-boundaries.gb');
    if (!response.ok) throw Error('VISUAL_FIXTURE_UNAVAILABLE');
    return { sourceFileId: 'helix-boundaries-v1', displayName: 'SYNTHETIC-helix-boundaries.gb', bytes: await response.arrayBuffer() };
  }
  let text = DEMO_GENBANK, name = 'pbr322-j01749.1.gb', source = 'demo-pbr322';
  if (datasetKey === 'fixture-unannotated-400') { text = '>seq1 unannotated 400 bp fixture\n' + UNANNOTATED_FASTA + '\n'; name = UNANNOTATED_FILENAME; source = UNANNOTATED_SOURCE_ID; }
  if (datasetKey === 'fixture-dense') {
    const features = Array.from({length:100}, (_, i) => '     misc_feature    ' + (i * 20 + 1) + '..' + (i * 20 + 101) + '\n                     /label="TEST_FIXTURE_dense_annotation_' + i + '_very_long_name_for_layout_capacity_check"').join('\n');
    text = text.replace(/^(FEATURES.*)$/m, '$1\n' + features); source = 'fixture-dense'; name = 'TEST-FIXTURE-dense.gb';
  }
  return { sourceFileId: source, displayName: name, bytes: new TextEncoder().encode(text).buffer as ArrayBuffer };
}

async function travelTo(focusBp: number): Promise<void> {
  controller.seek(focusBp);
  await controller.flush();
}

async function schedule(loadFixture = false): Promise<void> {
  const ticket = ++generation;
  stateReady = false; fontsReady = false;
  document.documentElement.setAttribute('data-ready', 'false');
  pendingRender = pendingRender.catch(() => {}).then(async () => {
    if (ticket !== generation) return;
    if (loadFixture || !application.manifest) {
      if (!captureEnabled() && !loadedKey && await application.restore()) loadedKey = 'restored';
      else { await application.import([await fixture()]); loadedKey = datasetKey; }
    }
    if (ticket !== generation) return;
    const record = application.manifest!.records.find(r => r.id === scenario.recordId) ?? application.manifest!.records[0]!;
    const windows = desiredWindows(record.lengthBp);
    const retained = controller.viewState;
    const sameDataset = retained?.datasetRevision === application.manifest!.datasetRevision;
    const view = await application.view({ recordId: record.id, focusBp: scenario.focusBp, detailWindowBp: windows.detailWindowBp, contextWindowBp: windows.contextWindowBp, playing: frozenScene ? false : sameDataset ? retained.playing : settings.autoTravel, travelBpPerSecond: sameDataset ? retained.travelBpPerSecond : settings.travelBpPerSecond }, controller.analysisOptions, controller.analysisId);
    if (ticket !== generation) return;
    committed = view;
    controller.attach(view);
    scenario = { ...scenario, recordId: view.state.recordId, focusBp: view.state.focusBp, detailWindowBp: view.state.detailWindowBp, contextWindowBp: view.state.contextWindowBp, locale: locale === 'zh' ? 'zh-CN' : 'en' };
    lastError = null; loading = false; setLoading(false);
    paint();
    status('');
    stateReady = true;
    document.documentElement.setAttribute('data-ready', 'true');
  });
  return pendingRender;
}

export async function renderViewport(width: number, height: number, nextLocale: Locale = locale): Promise<Layout> {
  locale = nextLocale;
  scenario.viewport = { width, height, deviceScaleFactor: window.devicePixelRatio || 1 };
  const layout = computeHudLayout();
  const windows = committed ? desiredWindows(committed.record.lengthBp) : null;
  if (committed && windows && committed.state.recordId === scenario.recordId && committed.state.focusBp === scenario.focusBp &&
      committed.state.detailWindowBp === windows.detailWindowBp && committed.state.contextWindowBp === windows.contextWindowBp) {
    paint();
    return layout;
  }
  if (committed && windows) { controller.setWindows(windows.detailWindowBp, windows.contextWindowBp); await controller.flush(); paint(); return layout; }
  await schedule();
  return layout;
}
export async function mount(target: HTMLElement, initial: Locale = 'en'): Promise<Layout> { root = target; return renderViewport(window.innerWidth, window.innerHeight, initial); }
export async function setUiScale(value: number): Promise<void> { uiScale = clampUiScale(value); paint(); }
export async function setDataset(key: string): Promise<void> { datasetKey = key; await schedule(true); }

export async function setScenario(next: TestScenario): Promise<void> {
  frozenScene = true;
  helix?.freeze(next.cameraAngleRad, next.timeMs, next.seed);
  scenario = structuredClone(next);
  locale = next.locale === 'zh-CN' ? 'zh' : 'en';
  datasetKey = next.fixtureId === 'pbr322-j01749.1' ? 'demo-pbr322' : next.fixtureId;
  detailOverride = next.detailWindowBp;
  await schedule(loadedKey !== datasetKey);
}

const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
export async function awaitReady(): Promise<{ datasetRevision: string; viewRevision: number }> {
  const ticket = generation;
  await pendingRender;
  if (ticket !== generation) throw Error('SCENARIO_SUPERSEDED');
  await document.fonts.ready;
  if (current) fitPanelCapacity(current.root, locale);
  if (helix) helix.renderer.draw(helix.clock.angleRad, helix.clock.styleTimeMs);
  await nextFrame(); await nextFrame();
  const report = measureFonts(document, FONT_FAMILIES);
  fontsReady = report.ready && report.families.every(f => f.loaded);
  if (!fontsReady) throw Error('FONTS_NOT_READY');
  if (!committed || !root || root.querySelectorAll('[data-region]').length !== 18 || root.querySelectorAll('.base').length !== committed.detail.sequence.length) throw Error('VIEW_NOT_READY');
  if (helix && !helix.capture().ready) throw Error('GPU_FIRST_FRAME_PENDING');
  if (ticket !== generation) throw Error('SCENARIO_SUPERSEDED');
  stateReady = true;
  document.documentElement.setAttribute('data-ready', 'true');
  return { datasetRevision: committed.state.datasetRevision, viewRevision: committed.state.viewRevision };
}

export function captureState(stem: string | null = null): VisualCaptureState {
  if (!root || !committed) throw Error('VIEW_PENDING');
  const layout = computeHudLayout();
  const helixState = helix?.capture();
  return buildCaptureState({
    snapshot: committed, stem, capturedAt: new Date().toISOString(), scenario: currentScenario(), layout,
    datasetRevision: committed.state.datasetRevision, recordId: committed.state.recordId, viewRevision: committed.state.viewRevision,
    stateReady, fontsReady, dom: measureDom(root, layout), fonts: measureFonts(document, FONT_FAMILIES), versions: VERSIONS,
    diagnosticCodes: [...diagnostics].filter(Boolean),
    render: { backend: helixState ? helixState.backend as 'webgl2' | 'canvas2d' : 'dom', helix: helixState, sourceFiles: application.manifest?.sourceFiles, dpr: window.devicePixelRatio || 1, locale, detailWindowBp: committed.state.detailWindowBp, animationTimeMs: scenario.timeMs, uiScale, datasetKey,
      cssWidth: window.innerWidth, cssHeight: window.innerHeight, renderWidth: Math.round(window.innerWidth * devicePixelRatio), renderHeight: Math.round(window.innerHeight * devicePixelRatio), deviceScaleFactor: devicePixelRatio,
      effectiveFps: (helixState?.frames as { averageFps: number | null } | undefined)?.averageFps ?? 0, drawCount: (helixState?.frames as { drawCount: number } | undefined)?.drawCount ?? paintedFrames },
  });
}
export async function submitCapture(stem: string): Promise<VisualCaptureState> {
  await awaitReady(); const state = captureState(stem);
  const response = await fetch('/__capture?stem=' + encodeURIComponent(stem), { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(state) });
  if (!response.ok) throw Error('CAPTURE_SUBMIT_FAILED');
  document.documentElement.setAttribute('data-capture-ready', stem);
  return state;
}
export function bridgeStatus(): unknown { return bridge ? { origin: bridge.origin, status: bridge.session.status, lastAppliedSeq: bridge.session.lastAppliedSeq, datasetRevision: bridge.session.currentManifest?.datasetRevision ?? null, lastError: bridge.session.lastError?.code ?? null } : null; }

function bridgeOptions(): BridgeBootOptions {
  return {
    onEvent: event => {
      if (event.kind === 'disconnected') { disconnected = true; status(event.kind); repaint(); }
      if (event.kind === 'connected') { disconnected = false; repaint(); }
      if (event.kind === 'navigation_failed') status(event.kind);
    },
    onView: view => applyBridgeView(view),
  };
}

function openBridge(raw: string): void {
  bridge?.stop();
  try {
    bridge = startBridge(raw, bridgeOptions());
    const activeBridge = bridge;
    application.loadExternalRecord = recordId => activeBridge.loadRecord(recordId);
  }
  catch (error) { bridge = null; lastError = (error as Error).message; status('BRIDGE_URL_INVALID'); }
}

function dispatchWe(event: WeEvent): void {
  if (event.kind === 'properties') {
    const result = parseWePatch(settings, event.patch);
    settings = result.settings;
    if (result.settingsIssues.length || result.hostIssues.length) {
      lastError = 'WE_PROPERTY_INVALID';
      diagnostics.add('WE_PROPERTY_INVALID');
    }
    applySettings();
    return;
  }
  if (event.kind === 'general') {
    const fps = parseGeneralFps(event.patch);
    if (fps !== null) { hostFps = fps; helix?.setFrameBudget(effectiveTargetFps(settings.targetFps, hostFps)); if (committed) repaint(); }
    return;
  }
  hostPaused = event.paused;
  helix?.pause('host', event.paused);
}

function bridgeCommand(view: BridgeViewData) {
  return {
    navCommandSeq: view.navCommandSeq ?? 0,
    datasetRevision: view.datasetRevision,
    recordId: view.recordId,
    focusBp: view.focusBp,
    selectedFeatureId: view.selectedFeatureId,
    selectedRestrictionId: view.selectedRestrictionId,
    pauseTravel: view.pauseTravel,
  };
}

async function bootstrapBridgeView(view: BridgeViewData): Promise<void> {
  if (application.manifest?.datasetRevision !== view.datasetRevision || committed?.record.id !== view.recordId) await application.attachExternal(view.dataset);
  const result = await application.view({ recordId: view.recordId, focusBp: view.focusBp, detailWindowBp: view.detailBp, contextWindowBp: view.contextBp, selectedFeatureId: view.selectedFeatureId, selectedRestrictionId: view.selectedRestrictionId, playing: view.pauseTravel ? false : controller.viewState?.playing ?? settings.autoTravel, travelBpPerSecond: controller.viewState?.travelBpPerSecond ?? settings.travelBpPerSecond }, controller.analysisOptions, controller.analysisId);
  committed = result;
  controller.attach(result);
  paint(); status('');
}

function applyBridgeView(view: BridgeViewData): void {
  const ticket = ++generation;
  stateReady = false;
  pendingRender = pendingRender.catch(() => {}).then(async () => {
    if (ticket !== generation) return;
    const state = controller.viewState;
    if (state && state.datasetRevision === view.datasetRevision && state.recordId === view.recordId) {
      const instance = view.bridgeInstanceId ?? 'bridge';
      if (controller.applyNavigation(instance, bridgeCommand(view))) repaint();
      return;
    }
    await bootstrapBridgeView(view);
  });
  void pendingRender.catch(error => status(String((error as Error).message ?? error)));
}

export function installTestHook(): void {
  const flush = async () => { await controller.flush(); };
  (window as unknown as { __DNAWALL_TEST__: unknown }).__DNAWALL_TEST__ = { setScenario, awaitReady, captureState, render: renderViewport, setUiScale, setDataset, model: currentModel, scenario: currentScenario, bridge: bridgeStatus, uiScale: currentUiScale, dataset: currentDatasetKey, locale: () => locale, fonts,
    setSources: async (sources: Array<{ sourceFileId: string; displayName: string; bytes: number[] | string }>) => { await application.import(sources.map(source => ({ ...source, bytes: typeof source.bytes === 'string' ? new TextEncoder().encode(source.bytes).buffer as ArrayBuffer : new Uint8Array(source.bytes).buffer }))); loadedKey = 'e2e-synthetic'; await schedule(false); },
    live: () => controller.viewState,
    settings: () => ({ ...settings }), host: () => ({ mode: isWeHost ? 'we' : hostRole, storage: weStorage }), native: () => ({ role: hostRole, available: nativeAvailable, displayId: hostDisplayId, paused: nativePaused, hostState: nativeHost?.hostState ?? null }), we: (event: WeEvent) => dispatchWe(event), previewSettings: (patch: Partial<WallpaperSettings>) => { settings = savePreviewSettings(previewStorage(), patch).settings; applySettings(); },
    updateSettings: (patch: Partial<WallpaperSettings>) => updateSettings(patch, false), importFiles: () => { void importFiles(); },
    ui: () => ui, view: () => committed ? { datasetRevision: committed.state.datasetRevision, viewRevision: committed.state.viewRevision, recordId: committed.state.recordId, focusBp: committed.state.focusBp, detailWindowBp: committed.state.detailWindowBp, contextWindowBp: committed.state.contextWindowBp, playing: committed.state.playing, selectedFeatureId: committed.state.selectedFeatureId, selectedRestrictionId: committed.state.selectedRestrictionId } : null,
    actions: () => controller.events,
    dispatch: { seek: async (bp: number) => { controller.seek(bp); await flush(); }, travel: async (seconds: number) => { controller.travel(seconds); await flush(); },
      setPlaying: async (playing: boolean) => { controller.setPlaying(playing); await flush(); repaint(); }, selectFeature: async (id: string) => { controller.selectFeature(id); await flush(); },
      selectRestriction: async (id: string) => { controller.selectRestriction(id); await flush(); }, selectRecord: async (id: string) => { controller.selectRecord(id); await flush(); },
      setWindows: async (detail: number, context: number) => { controller.setWindows(detail, context); await flush(); }, setTravelSpeed: async (bp: number) => { controller.setTravelSpeed(bp); repaint(); },
      setAnalysis: async (patch: { orfEnabled?: boolean; orfTableId?: 1 | 11 }) => { controller.setAnalysis(patch); await flush(); },
      console: (open: boolean) => { consoleOpen = open; repaint(); } },
    helix: { capture: () => helix?.capture(), configure: (options: Parameters<HelixExperience['configure']>[0]) => helix?.configure(options),
      run: (options: Parameters<HelixExperience['run']>[0]) => { frozenScene = false; if (options && options.travel !== undefined) controller.setPlaying(options.travel); helix?.run(options); },
      pause: (reason: string, paused: boolean) => { helix?.pause(reason, paused); },
      resetMetrics: () => helix?.renderer.resetMetrics(),
      seek: async (focusBp: number) => { await travelTo(focusBp); },
      selectFeature: async (featureId: string) => { controller.selectFeature(featureId); await flush(); },
      dispose: () => { helix?.dispose(); },
    },
  };
}

const target = document.getElementById('app');
if (target) {
  root = target;
  target.textContent = locale === 'zh' ? '正在载入数据…' : 'Loading data…';
  interactions = bindInteractions({ root: target, controller, getUi: () => ui ?? composeUi(), setUi: patch => applyUiPatch(patch), repaint, setSettings: (patch, persist) => updateSettings(patch, persist), importFiles: () => { void importFiles(); } });
  weAdapter.attach(dispatchWe);
  applySettings();
  if (search.has('bridge')) {
    const raw = search.get('bridge');
    if (raw) openBridge(raw);
  } else void schedule(true).catch(error => status(error.message));
  if (captureEnabled()) {
    installTestHook();
    const stem = search.get('capture');
    if (stem) void submitCapture(stem).catch(async error => {
      document.documentElement.setAttribute('data-capture-error', String(error));
      await fetch('/__capture?stem=' + encodeURIComponent(stem) + '&failed=1', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({error:String(error)}) });
    });
  }
  window.addEventListener('resize', () => { void renderViewport(window.innerWidth, window.innerHeight).catch(error => status(error.message)); });
  window.addEventListener('pagehide', () => { if (loadingNoticeTimer !== null) clearTimeout(loadingNoticeTimer); rulerTransition.dispose(); interactions?.dispose(); controller.dispose(); helix?.dispose(); bridge?.stop(); weAdapter.dispose(); nativeHost?.dispose(); application.dispose(); });
}

