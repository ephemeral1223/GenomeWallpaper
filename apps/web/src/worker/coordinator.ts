/**
 * Worker coordinator (task 04): the science-side owner of the resident dataset.
 *
 * Ownership path (`docs/interface-contracts.md:562`):
 *   parse → host validates/saves → atomic store commit → `attachDataset` transfers
 *   the resident sequence into this coordinator.
 * So `parse` here never touches the store: it returns the whole `ImportResult`
 * and the main thread decides whether to commit (T04-F02).
 *
 * Everything is derived from the resident dataset; a `queryWindow` returns one
 * committed `ViewSnapshot` (same datasetRevision/record for every field), with
 * explicitly `pending` fields where a value genuinely is not computed yet.
 *
 * Node-testable: no DOM, no Worker global, no timers.
 */
import {
  ENZYME_CATALOG,
  ENZYME_CATALOG_VERSION,
  FeatureRangeIndex,
  analyzeOrf,
  buildBaseBins,
  buildLevelTiles,
  buildTilesHierarchy,
  compositionStatistics,
  countBases,
  gcFraction,
  gcSkew,
  atSkew,
  groupCdsUnits,
  importSources,
  mergeBaseCounts,
  scanCatalog,
  summarizeAnnotations,
  translateCdsUnit,
  windowIntervals,
  windowStart,
  type AnalysisOptions,
  type BaseCounts,
  type CdsTranslationResult,
  type Computation,
  type Feature,
  type FeaturePage,
  type ImportResult,
  type ImportSource,
  type Interval,
  type OrfResult,
  type ParsedDataset,
  type ParsedRecord,
  type RecordAnalysisSummary,
  type RestrictionHit,
  type RestrictionPage,
  type SequenceWindow,
  type StatisticsTile,
  type Topology,
  type ViewSnapshot,
  type ViewState,
  type WindowStatistics,
} from "@genome-wallpaper/core";
import type {
  AnalysePayload,
  AnalyseResult,
  BuildTilesPayload,
  ParsePayload,
  QueryWindowPayload,
} from "../protocol.ts";
import type { HandlerContext, ReplyStream, WorkerHandlers } from "./dispatch.ts";
import { coreJob } from './core-job.ts';
import { hudFromSnapshot, type HudModel } from '../data/hud-model.ts';

const FEATURE_PAGE_DEFAULT = 200;
const FEATURE_PAGE_MAX = 1000;
const RESTRICTION_PAGE_DEFAULT = 200;
const RESTRICTION_PAGE_MAX = 1000;
const TILES_PER_PROGRESS = 4;

export interface CoordinatorOptions {
  /** Import id for the parse result; omitted, the datasetId is content-derived. */
  datasetId?: string;
  datasetRevision: string;
  enzymeCatalogVersion?: string;
}

interface ResidentRecord {
  record: ParsedRecord;
  sequence: string;
  index: FeatureRangeIndex;
  hits: RestrictionHit[] | null;
  summary: RecordAnalysisSummary | null;
  orfs: Map<string, OrfResult>;
  hud: HudModel | null;
  /** Bounded window results over immutable annotations, including full totals. */
  featureWindows: Map<string, Feature[]>;
}

function decodeAscii(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

function encodeAscii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Clamp a window start the way `window.ts` expects (it never clamps itself). */
function sliceIntervals(sequence: string, intervals: readonly Interval[]): string {
  let out = "";
  for (const iv of intervals) out += sequence.slice(iv.start, iv.end);
  return out;
}

export class Coordinator {
  private resident: ParsedDataset | null = null;
  private records = new Map<string, ResidentRecord>();
  private tiles = new Map<string, StatisticsTile[]>();
  private revision: string;
  private readonly enzymeCatalogVersion: string;

  constructor(private readonly options: CoordinatorOptions) {
    this.revision = options.datasetRevision;
    this.enzymeCatalogVersion = options.enzymeCatalogVersion ?? ENZYME_CATALOG_VERSION;
  }

  /** Dataset revision the coordinator currently holds. */
  get datasetRevision(): string {
    return this.revision;
  }

  /** True once `attachDataset` handed over a resident dataset. */
  get attached(): boolean {
    return this.resident !== null;
  }

  async *parse(payload: ParsePayload, context: HandlerContext): ReplyStream {
    yield { status: "progress", payload: { stage: "parse", completed: 0, total: 1 } };
    const sources: ImportSource[] = payload.files.map((f) => ({
      sourceFileId: f.sourceFileId,
      displayName: f.displayName,
      bytes: new Uint8Array(f.bytes),
    }));
    let result: ImportResult;
    try {
      const importOptions = this.options.datasetId ? { datasetId: this.options.datasetId } : undefined;
      result = await coreJob<ImportResult>('parse', { sources, options: importOptions }, context);
    } catch (err) {
      // Unexpected parser failure: the caller still gets an ImportResult so the
      // UI has one uniform shape (contract §5: parse failure is not a crash).
      result = {
        status: "error",
        dataset: null,
        diagnostics: [
          {
            code: "IMPORT_FAILED",
            severity: "error",
            message: err instanceof Error ? err.message : String(err),
          },
        ],
      };
    }
    if (context.isCancelled()) {
      yield { status: "cancelled" };
      return;
    }
    yield { status: "success", payload: result };
  }

  async *analyse(payload: AnalysePayload, context: HandlerContext): ReplyStream {
    if (payload.kind === "probe") {
      const buffer = payload.buffer ?? new ArrayBuffer(0);
      const checksum = fnv1a32(new Uint8Array(buffer));
      yield {
        status: "success",
        payload: { kind: "probe", buffer, length: buffer.byteLength, checksum, elapsedMs: 0 } satisfies AnalyseResult,
      };
      return;
    }
    if (payload.kind === "attachDataset") {
      if (context.isCancelled()) {
        yield { status: "cancelled" };
        return;
      }
      this.attach(payload.dataset);
      yield {
        status: "success",
        payload: { kind: "attachDataset", datasetRevision: this.revision } satisfies AnalyseResult,
      };
      return;
    }
    const entry = this.records.get(payload.recordId);
    if (!entry) {
      yield { status: "error", error: { code: "UNKNOWN_RECORD", message: `no resident record ${payload.recordId}` } };
      return;
    }
    await this.prepare(entry, payload.options, payload.analysisRevision, context);
    const summary = this.summaryOf(entry);
    const orfs = entry.orfs.get(this.orfKey(payload.analysisRevision, payload.options))!;
    yield {
      status: "success",
      payload: {
        kind: "record",
        recordId: payload.recordId,
        analysisRevision: payload.analysisRevision,
        summary,
        orfs,
      } satisfies AnalyseResult,
    };
  }

  async *buildTiles(payload: BuildTilesPayload, context: HandlerContext): ReplyStream {
    const entry = this.records.get(payload.recordId);
    if (!entry) {
      yield { status: "error", error: { code: "UNKNOWN_RECORD", message: `no resident record ${payload.recordId}` } };
      return;
    }
    const lengthBp = entry.record.summary.lengthBp;
    const cached = this.tiles.get(payload.recordId);
    if (cached) { yield { status: 'success', payload: { recordId: payload.recordId, tiles: cached } }; return; }
    const revision = this.revision;
    yield { status: 'progress', payload: { stage: 'tiles-computing', completed: 0, total: null } };
    const all = await coreJob<StatisticsTile[]>('tiles', { revision, recordId: payload.recordId, sequence: entry.sequence }, context);
    if (revision !== this.revision) throw Error('STALE_DATASET');
    // Tiles are published in batches; nothing is active before the success reply.
    for (let i = 0; i < all.length; i += TILES_PER_PROGRESS) {
      if (context.isCancelled()) {
        yield { status: "cancelled" };
        return;
      }
      const batch = all.slice(i, i + TILES_PER_PROGRESS);
      yield {
        status: "progress",
        payload: { stage: "tiles", completed: Math.min(i + batch.length, all.length), total: all.length, tiles: batch },
      };
    }
    // A cancel that arrived while the last batch was streaming must not
    // activate anything: publication is the commit point (T04-F04).
    if (context.isCancelled()) {
      yield { status: "cancelled" };
      return;
    }
    this.tiles.set(payload.recordId, all);
    yield { status: "success", payload: { recordId: payload.recordId, tiles: all } };
  }

  async *queryWindow(payload: QueryWindowPayload, context: HandlerContext): ReplyStream {
    const state = payload.state;
    if (this.attached && (state.datasetRevision !== this.revision || (context.datasetRevision !== undefined && context.datasetRevision !== this.revision) || (context.viewRevision !== undefined && context.viewRevision !== state.viewRevision))) {
      yield { status: 'error', error: { code: 'STALE_VIEW', message: 'query identity does not match the resident dataset or analysis' } };
      return;
    }
    const entry = this.records.get(state.recordId);
    if (!entry) {
      yield { status: "error", error: { code: "UNKNOWN_RECORD", message: `no resident record ${state.recordId}` } };
      return;
    }
    if (context.isCancelled()) {
      yield { status: "cancelled" };
      return;
    }
    await this.prepare(entry, payload.analysisOptions, payload.analysisRevision, context);
    if (context.isCancelled() || state.datasetRevision !== this.revision) { yield { status: 'cancelled' }; return; }
    yield { status: "success", payload: this.snapshot(entry, state, payload) };
  }

  handlers(): WorkerHandlers {
    return {
      parse: (p, c) => this.parse(p, c),
      analyse: (p, c) => this.analyse(p, c),
      queryWindow: (p, c) => this.queryWindow(p, c),
      buildTiles: (p, c) => this.buildTiles(p, c),
    };
  }

  /** Take ownership of a committed dataset (main thread already persisted it). */
  attach(dataset: ParsedDataset): void {
    this.resident = dataset;
    this.records.clear();
    this.tiles.clear();
    // The content-addressed revision wins: it is what the store persisted.
    this.revision = dataset.manifest.datasetRevision || this.revision;
    for (const record of dataset.records) {
      const index = new FeatureRangeIndex(record.summary.id, record.summary.lengthBp);
      for (const feature of record.features) index.add(feature);
      this.records.set(record.summary.id, {
        record,
        sequence: decodeAscii(record.sequence),
        index,
        hits: null,
        summary: null,
        orfs: new Map(),
        hud: null,
        featureWindows: new Map(),
      });
    }
  }

  private orfKey(revision: string, options: AnalysisOptions): string { return revision + ':' + JSON.stringify(options); }

  private async prepare(entry: ResidentRecord, options: AnalysisOptions, analysisRevision: string, context: HandlerContext): Promise<void> {
    const revision = this.revision;
    const p = { revision, dataset: { ...this.resident!, records: [entry.record] }, recordId: entry.record.summary.id, sequence: entry.sequence, topology: entry.record.summary.topology, features: entry.record.features, annotationStatus: entry.record.summary.annotationStatus, options, analysisRevision };
    if (entry.summary === null) {
      const result = await coreJob<{ hits: RestrictionHit[]; summary: RecordAnalysisSummary; hud: HudModel }>('global', p, context);
      if (context.isCancelled() || revision !== this.revision) throw Error('JOB_CANCELLED');
      entry.hits = result.hits;
      entry.summary = result.summary;
      entry.hud = result.hud;
    }
    const key = this.orfKey(analysisRevision, options);
    if (!options.orfEnabled) entry.orfs.set(key, analyzeOrf('', entry.record.summary.topology, options, revision, analysisRevision, entry.record.summary.id));
    if (options.orfEnabled && !entry.orfs.has(key)) {
      const result = await coreJob<OrfResult>('orf', p, context);
      if (context.isCancelled() || revision !== this.revision) throw Error('JOB_CANCELLED');
      entry.orfs.clear();
      entry.orfs.set(key, result);
    }
  }

  private hitsOf(entry: ResidentRecord): RestrictionHit[] {
    if (entry.hits === null) {
      entry.hits = scanCatalog(ENZYME_CATALOG, entry.sequence, {
        recordId: entry.record.summary.id,
        topology: entry.record.summary.topology,
      });
    }
    return entry.hits;
  }

  private summaryOf(entry: ResidentRecord): RecordAnalysisSummary {
    if (entry.summary === null) {
      const composition = compositionStatistics(entry.sequence, entry.record.summary.topology);
      const annotations = summarizeAnnotations(entry.record.features, entry.record.summary.annotationStatus);
      entry.summary = {
        composition,
        annotations,
        restrictionCount: this.hitsOf(entry).length,
        enzymeCatalogVersion: this.enzymeCatalogVersion,
      };
    }
    return entry.summary;
  }

  private windowStatistics(
    entry: ResidentRecord,
    intervals: readonly Interval[],
    sequence: string,
  ): WindowStatistics {
    const counts = countBases(sequence);
    const overlap = this.overlappingFeatures(entry, intervals);
    return {
      datasetRevision: this.revision,
      recordId: entry.record.summary.id,
      intervals: intervals.map((iv) => ({ start: iv.start, end: iv.end })),
      counts,
      gcFraction: gcFraction(counts),
      gcSkew: gcSkew(counts),
      atSkew: atSkew(counts),
      annotationStatus: entry.record.summary.annotationStatus,
      geneCount: entry.record.summary.annotationStatus === "notProvided" ? null : countType(overlap, "gene"),
      cdsCount: entry.record.summary.annotationStatus === "notProvided" ? null : countType(overlap, "CDS"),
    };
  }

  private overlappingFeatures(entry: ResidentRecord, intervals: readonly Interval[]): Feature[] {
    const key = intervals.map(iv => `${iv.start}:${iv.end}`).join(',');
    const cached = entry.featureWindows.get(key);
    if (cached) {
      entry.featureWindows.delete(key);
      entry.featureWindows.set(key, cached);
      return cached;
    }
    const byId = new Map<string, Feature>();
    for (const iv of intervals) {
      if (iv.end <= iv.start) continue;
      for (const span of entry.index.query(iv.start, iv.end).spans) byId.set(span.feature.id, span.feature);
    }
    const ordered = [...byId.values()].sort((a, b) => (a.parts[0]?.start ?? 0) - (b.parts[0]?.start ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    entry.featureWindows.set(key, ordered);
    if (entry.featureWindows.size > 4) entry.featureWindows.delete(entry.featureWindows.keys().next().value!);
    return ordered;
  }

  private featurePage(
    entry: ResidentRecord,
    intervals: readonly Interval[],
    offset: number,
    limit: number,
  ): FeaturePage {
    // Circular split intervals share one complete, stably ordered logical page.
    const ordered = this.overlappingFeatures(entry, intervals);
    return {
      schemaVersion: 1,
      datasetRevision: this.revision,
      recordId: entry.record.summary.id,
      total: ordered.length,
      offset,
      limit,
      items: ordered.slice(offset, offset + limit),
    };
  }

  private restrictionPage(
    entry: ResidentRecord,
    intervals: readonly Interval[],
    offset: number,
    limit: number,
  ): RestrictionPage {
    const hits = this.hitsOf(entry).filter((hit) =>
      intervals.some((iv) => hit.recognitionStart < iv.end && iv.start < hit.recognitionStart + 1),
    );
    const sorted = [...hits].sort((a, b) => a.recognitionStart - b.recognitionStart || (a.id < b.id ? -1 : 1));
    return { total: sorted.length, offset, limit, items: sorted.slice(offset, offset + limit) };
  }

  private translations(
    entry: ResidentRecord,
    selectedFeatureId: string | null,
  ): Computation<CdsTranslationResult[]> {
    if (selectedFeatureId === null) return { status: "ready", value: [], reasonCode: null };
    const selected = entry.record.features.find((f) => f.id === selectedFeatureId);
    if (!selected) return { status: "ready", value: [], reasonCode: null };
    const units = groupCdsUnits(entry.record.features).filter(
      (unit) => unit.featureIds.includes(selected.id) || unit.parentId === selected.id,
    );
    if (units.length === 0) return { status: "ready", value: [], reasonCode: null };
    return {
      status: "ready",
      value: units.map((unit) => translateCdsUnit(unit, entry.sequence, this.revision, entry.record.summary.id)),
      reasonCode: null,
    };
  }

  private snapshot(entry: ResidentRecord, state: ViewState, payload: QueryWindowPayload): ViewSnapshot {
    const recordId = entry.record.summary.id;
    const lengthBp = entry.record.summary.lengthBp;
    const topology = entry.record.summary.topology;
    const detailLength = Math.max(0, Math.min(state.detailWindowBp, lengthBp));
    const detailStart = windowStart(state.focusBp, state.detailWindowBp, lengthBp, topology);
    const detailIntervals = windowIntervals(detailStart, detailLength, lengthBp, topology);
    const contextLength = Math.max(0, Math.min(state.contextWindowBp, lengthBp));
    const contextStart = windowStart(state.focusBp, state.contextWindowBp, lengthBp, topology);
    const contextIntervals = windowIntervals(contextStart, contextLength, lengthBp, topology);
    const detailSeq = sliceIntervals(entry.sequence, detailIntervals);
    const contextSeq = sliceIntervals(entry.sequence, contextIntervals);

    const featureLimit = clampLimit(payload.featureLimit, FEATURE_PAGE_DEFAULT, FEATURE_PAGE_MAX);
    const restrictionLimit = clampLimit(payload.restrictionLimit, RESTRICTION_PAGE_DEFAULT, RESTRICTION_PAGE_MAX);
    const selectedFeatureId = state.selectedFeatureId;
    const selectedRestrictionId = state.selectedRestrictionId;
    const selectedFeature = selectedFeatureId === null ? null : entry.record.features.find((f) => f.id === selectedFeatureId) ?? null;
    const selectedRestriction = selectedRestrictionId === null ? null : this.hitsOf(entry).find((h) => h.id === selectedRestrictionId) ?? null;

    const orfs: Computation<OrfResult> = payload.analysisOptions.orfEnabled
      ? {
          status: "ready",
          value: entry.orfs.get(this.orfKey(payload.analysisRevision, payload.analysisOptions))!,
          reasonCode: null,
        }
      : { status: "unavailable", value: null, reasonCode: "ORF_DISABLED" };

    const snapshot: ViewSnapshot = {
      schemaVersion: 1,
      state: { ...state },
      record: entry.record.summary,
      detail: {
        datasetRevision: this.revision,
        recordId,
        intervals: detailIntervals,
        sequence: encodeAscii(detailSeq),
      } satisfies SequenceWindow,
      contextIntervals,
      detailStatistics: this.windowStatistics(entry, detailIntervals, detailSeq),
      contextStatistics: this.windowStatistics(entry, contextIntervals, contextSeq),
      contextComposition: compositionStatistics(contextSeq, topology),
      contextFeatures: this.featurePage(entry, contextIntervals, payload.featureOffset, featureLimit),
      contextRestrictions: this.restrictionPage(entry, contextIntervals, payload.restrictionOffset, restrictionLimit),
      statisticsTiles: this.tiles.get(recordId) ?? [],
      selectedFeature,
      selectedRestriction,
      selectedTranslations: this.translations(entry, selectedFeatureId),
      globalAnalysis: { status: "ready", value: this.summaryOf(entry), reasonCode: null },
      orfs,
    };
    return Object.assign(snapshot, { presentation: hudFromSnapshot(entry.hud!, snapshot, entry.sequence, this.overlappingFeatures(entry, contextIntervals)) });
  }
}

function clampLimit(value: number, fallback: number, max: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}

function countType(features: readonly Feature[], type: string): number {
  let n = 0;
  for (const f of features) if (f.type === type) n++;
  return n;
}

/** FNV-1a32 checksum used by the G0 probe round-trip (contract §5). */
function fnv1a32(bytes: Uint8Array): number {
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return hash >>> 0;
}

export { fnv1a32 };
