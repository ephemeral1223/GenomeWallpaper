import { ENZYME_CATALOG_VERSION, type AnalysisOptions, type DatasetManifest, type ImportResult, type ParsedDataset, type ViewSnapshot, type ViewState } from '@genome-wallpaper/core';
import type { HudModel } from '../data/hud-model.ts';
import { WorkerClient, createBrowserWorker, type WorkerLike } from './worker-client.ts';
import { importAndAttach } from './dataset-session.ts';
import type { Store } from '../store/types.ts';

export type PresentedView = ViewSnapshot & { presentation: HudModel };
export const ANALYSIS_DEFAULTS: AnalysisOptions = { orfEnabled: false, orfTableId: 11, orfMinLengthNt: 90 };

/** The production ownership/commit path, shared by preview and bridge display. */
export class Application {
  client: WorkerClient;
  manifest: DatasetManifest | null = null;
  snapshot: PresentedView | null = null;
  loadExternalRecord?: (recordId: string) => Promise<ParsedDataset>;
  private viewRevision = 0;
  private generation = 0;
  private restoring = false;
  private external: ParsedDataset | null = null;
  private lastAnalysis: AnalysisOptions = { ...ANALYSIS_DEFAULTS };
  private lastAnalysisRevision = 'analysis-default';

  constructor(readonly store: Store, private readonly workerFactory: () => WorkerLike = () => createBrowserWorker(new URL('./assets/science-worker.js', document.baseURI)), private readonly onStatus: (code: string) => void = () => {}) {
    this.client = this.newClient();
  }

  private newClient(): WorkerClient {
    return new WorkerClient(this.workerFactory(), { onCrash: () => { void this.recover().catch(() => this.onStatus('WORKER_RECOVERY_FAILED')); } });
  }

  async import(files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }>): Promise<ParsedDataset> {
    const result = await importAndAttach(this.store, this.client, files, { datasetRevision: 'import-pending', viewRevision: ++this.viewRevision });
    if (result.status !== 'success' || !result.dataset) throw Error(result.errorCode ?? 'IMPORT_FAILED');
    this.manifest = result.dataset.manifest;
    this.external = null;
    return result.dataset;
  }

  async restore(): Promise<boolean> {
    const active = await this.store.readActiveDataset();
    if (!active) return false;
    const dataset = await this.store.readDataset(active.datasetId);
    if (!dataset || dataset.manifest.datasetRevision !== active.datasetRevision) throw Error('STORE_REVISION_MISMATCH');
    await this.attach(dataset);
    return true;
  }

  /** Parse in an isolated worker; neither the active store nor view is changed. */
  async prepareImport(files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }>): Promise<ParsedDataset> {
    const staging = new WorkerClient(this.workerFactory());
    try {
      const reply = await staging.parse(files, { datasetRevision: 'import-pending', viewRevision: 0 });
      const result = reply.payload as ImportResult | undefined;
      if (reply.status !== 'success' || result?.status !== 'success') throw Error(reply.error?.code ?? 'IMPORT_FAILED');
      return result.dataset;
    } finally { staging.dispose(); }
  }

  async attachExternal(dataset: ParsedDataset): Promise<void> {
    // The native host already atomically committed this dataset. Keep a copy
    // for recovery; the clone is the one whose sequence buffers are transferred.
    const staged = this.newClient();
    try {
      const revision = dataset.manifest.datasetRevision;
      const reply = await staged.attachDataset(structuredClone(dataset), { datasetRevision: revision, viewRevision: this.viewRevision });
      if (reply.status !== 'success') throw Error(reply.error?.code ?? 'ATTACH_FAILED');
      staged.setActiveRevision(revision);
      const previous = this.client;
      this.client = staged;
      this.external = dataset;
      this.manifest = dataset.manifest;
      this.generation++;
      previous.dispose();
    } catch (error) { staged.dispose(); throw error; }
  }

  private async attach(dataset: ParsedDataset): Promise<void> {
    const previous = this.manifest?.datasetRevision;
    if (previous) this.client.invalidate(previous);
    const revision = dataset.manifest.datasetRevision;
    const reply = await this.client.attachDataset(dataset, { datasetRevision: revision, viewRevision: this.viewRevision });
    if (reply.status !== 'success') throw Error(reply.error?.code ?? 'ATTACH_FAILED');
    this.manifest = dataset.manifest;
    this.client.setActiveRevision(revision);
  }

  private async recover(): Promise<void> {
    if (this.restoring) return;
    this.restoring = true;
    this.onStatus('WORKER_RECOVERING');
    const retained = this.snapshot?.state;
    try {
      this.client.dispose();
      this.client = this.newClient();
      if (this.external) await this.attach(structuredClone(this.external));
      else await this.restore();
      if (retained) this.snapshot = await this.view(retained, this.lastAnalysis, this.lastAnalysisRevision);
      this.onStatus('WORKER_RECOVERED');
    } finally { this.restoring = false; }
  }

  /**
   * Query one complete snapshot. `options.bumpRevision === false` keeps the
   * current `viewRevision` for analysis-only changes (ORF options), because
   * the contract only advances the view revision for view/selection changes
   * (docs/interface-contracts.md:411, :414).
   */
  async view(input: Partial<ViewState> = {}, analysisOptions: AnalysisOptions = ANALYSIS_DEFAULTS, analysisRevision = 'analysis-default', options: { bumpRevision?: boolean; commit?: boolean } = {}): Promise<PresentedView> {
    if (input.recordId && this.external && !this.external.records.some(record => record.summary.id === input.recordId)) {
      if (!this.loadExternalRecord) throw Error('RECORD_NOT_LOADED');
      const revision = this.external.manifest.datasetRevision;
      const loaded = await this.loadExternalRecord(input.recordId);
      if (loaded.manifest.datasetRevision !== revision || this.manifest?.datasetRevision !== revision) throw Error('STALE_VIEW');
      await this.attachExternal({ ...loaded, records: [...this.external.records, ...loaded.records.filter(record => !this.external!.records.some(existing => existing.summary.id === record.summary.id))] });
    }
    const manifest = this.manifest;
    if (!manifest) throw Error('NO_DATASET');
    const recordId = input.recordId ?? manifest.records[0]?.id;
    const record = manifest.records.find(r => r.id === recordId);
    if (!record) throw Error('UNKNOWN_RECORD');
    const generation = ++this.generation;
    this.lastAnalysis = { ...analysisOptions };
    this.lastAnalysisRevision = analysisRevision;
    const viewRevision = input.viewRevision ?? (options.bumpRevision === false ? this.viewRevision : this.viewRevision + 1);
    this.viewRevision = Math.max(this.viewRevision, viewRevision);
    const state: ViewState = { datasetRevision: manifest.datasetRevision, viewRevision, recordId: record.id, focusBp: Math.max(0, Math.min(record.lengthBp - 1, input.focusBp ?? 99)), detailWindowBp: Math.min(record.lengthBp, input.detailWindowBp ?? 56), contextWindowBp: Math.min(record.lengthBp, input.contextWindowBp ?? 2048), selectedFeatureId: input.selectedFeatureId ?? null, selectedRestrictionId: input.selectedRestrictionId ?? null, playing: input.playing ?? false, travelBpPerSecond: input.travelBpPerSecond ?? 12 };
    const context = { datasetRevision: state.datasetRevision, viewRevision: state.viewRevision };
    const tiles = await this.client.buildTiles({ recordId: record.id }, context);
    if (tiles.status !== 'success') throw Error(tiles.error?.code ?? 'TILES_FAILED');
    const reply = await this.client.queryWindow({ state, analysisOptions, analysisRevision, enzymeCatalogVersion: ENZYME_CATALOG_VERSION, featureOffset: 0, featureLimit: 1000, restrictionOffset: 0, restrictionLimit: 1000 }, context);
    if (reply.status !== 'success') throw Error(reply.error?.code ?? 'VIEW_FAILED');
    const snapshot = reply.payload as PresentedView;
    if (generation !== this.generation || snapshot.state.datasetRevision !== this.manifest?.datasetRevision) throw Error('STALE_VIEW');
    if (!snapshot.presentation || snapshot.presentation.datasetRevision !== state.datasetRevision || snapshot.presentation.recordId !== state.recordId) throw Error('PRESENTATION_IDENTITY_MISMATCH');
    if (options.commit !== false) this.acceptView(snapshot);
    return snapshot;
  }

  acceptView(view: PresentedView): void {
    if (view.state.datasetRevision === this.manifest?.datasetRevision) this.snapshot = view;
  }

  dispose(): void { this.generation++; this.client.dispose(); }
}
