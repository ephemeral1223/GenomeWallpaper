import type { DatasetManifest, Feature, ParsedDataset, RecordSummary, StatisticsTile } from "@genome-wallpaper/core";
import { windowIntervals, windowStart } from "@genome-wallpaper/core";
import { BridgeError, type BridgeClient, type FeatureWindowPage } from "./client.ts";

/** Contract: the host rejects a sequence window above 65536 bp. */
export const BRIDGE_MAX_WINDOW_BP = 65536;
/** Context feature pages stay well below the host limit; more pages are requested on demand. */
export const CONTEXT_FEATURE_LIMIT = 256;

export interface BridgeWindowSlice {
  start: number;
  end: number;
  sequence: Uint8Array;
}

export interface BridgeViewData {
  bridgeInstanceId?: string;
  navCommandSeq?: number;
  datasetRevision: string;
  recordId: string;
  record: RecordSummary;
  focusBp: number;
  detailBp: number;
  contextBp: number;
  detail: BridgeWindowSlice[];
  context: BridgeWindowSlice[];
  contextFeatures: FeatureWindowPage[];
  tile: StatisticsTile | null;
  dataset: ParsedDataset;
  selectedFeatureId: string | null;
  selectedRestrictionId: string | null;
  pauseTravel: boolean;
}

export interface LoadBridgeViewInput {
  manifest: DatasetManifest;
  recordId: string;
  focusBp: number;
  detailWindowBp: number;
  contextWindowBp: number;
  isCurrent?: () => boolean;
  cachedDataset?: ParsedDataset;
  selectedFeatureId?: string | null;
  selectedRestrictionId?: string | null;
  pauseTravel?: boolean;
}

function boundedSlices(intervals: readonly { start: number; end: number }[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const interval of intervals) {
    if (interval.end <= interval.start) continue;
    if (interval.end - interval.start > BRIDGE_MAX_WINDOW_BP) {
      throw new BridgeError("WINDOW_TOO_LARGE", "window of " + (interval.end - interval.start) + " bp exceeds the bridge limit");
    }
    out.push({ start: interval.start, end: interval.end });
  }
  return out;
}

/**
 * Reads the bounded first snapshot for one record: detail window, context
 * window, the feature pages that overlap it and the statistics tile holding
 * the focus. Only data the host actually serves is requested; nothing is
 * synthesised, and a failed request rejects instead of degrading to demo data.
 */
export async function loadBridgeView(client: BridgeClient, input: LoadBridgeViewInput): Promise<BridgeViewData> {
  const record = input.manifest.records.find((candidate) => candidate.id === input.recordId);
  if (!record) {
    throw new BridgeError("RECORD_NOT_FOUND", "record " + input.recordId + " is not part of dataset " + input.manifest.datasetId);
  }
  const lengthBp = record.lengthBp;
  if (!Number.isSafeInteger(input.focusBp) || input.focusBp < 0 || input.focusBp >= Math.max(lengthBp, 1)) {
    throw new BridgeError("BAD_REQUEST", "focus " + input.focusBp + " is outside record " + record.id + " (" + lengthBp + " bp)");
  }
  const datasetRevision = input.manifest.datasetRevision;
  const check = () => { if (input.isCurrent && !input.isCurrent()) throw new BridgeError('STALE_NAVIGATION', 'navigation was superseded'); };
  check();
  let dataset = input.cachedDataset;
  if (!dataset) {
    const sequence = new Uint8Array(lengthBp);
    for (let start = 0; start < lengthBp; start += BRIDGE_MAX_WINDOW_BP) {
      check();
      const end = Math.min(lengthBp, start + BRIDGE_MAX_WINDOW_BP);
      const chunk = await client.sequence({ datasetRevision, recordId: record.id, start, end });
      check();
      sequence.set(chunk.sequence, start);
    }
    const features: Feature[] = [];
    if (input.manifest.capabilities.features) {
      let total = Infinity;
      for (let offset = 0; offset < total;) {
        check();
        const page = await client.features({ datasetRevision, recordId: record.id, start: 0, end: lengthBp, offset, limit: 1000 });
        check();
        if (total !== Infinity && total !== page.total) throw new BridgeError('BRIDGE_BAD_PAYLOAD', 'feature count changed inside one revision');
        total = page.total;
        if (page.items.length === 0 && offset < total) throw new BridgeError('BRIDGE_BAD_PAYLOAD', 'feature pagination made no progress');
        features.push(...page.items);
        offset += page.items.length;
      }
    }
    dataset = { manifest: input.manifest, records: [{ summary: record, sequence, features, rawMetadata: {} }], diagnostics: [] };
  }
  const detailBp = Math.min(input.detailWindowBp, lengthBp);
  const contextBp = Math.min(input.contextWindowBp, lengthBp);
  const detailIntervals = boundedSlices(windowIntervals(windowStart(input.focusBp, detailBp, lengthBp, record.topology), detailBp, lengthBp, record.topology));
  const contextIntervals = boundedSlices(windowIntervals(windowStart(input.focusBp, contextBp, lengthBp, record.topology), contextBp, lengthBp, record.topology));

  const detail: BridgeWindowSlice[] = [];
  for (const interval of detailIntervals) {
    check();
    const window = await client.sequence({ datasetRevision, recordId: record.id, start: interval.start, end: interval.end });
    detail.push({ start: interval.start, end: interval.end, sequence: window.sequence });
  }
  const context: BridgeWindowSlice[] = [];
  for (const interval of contextIntervals) {
    check();
    if (interval.start === interval.end) continue;
    const window = await client.sequence({ datasetRevision, recordId: record.id, start: interval.start, end: interval.end });
    context.push({ start: interval.start, end: interval.end, sequence: window.sequence });
  }
  const contextFeatures: FeatureWindowPage[] = [];
  for (const interval of contextIntervals) {
    if (!input.manifest.capabilities.features) continue;
    contextFeatures.push(
      await client.features({ datasetRevision, recordId: record.id, start: interval.start, end: interval.end, limit: CONTEXT_FEATURE_LIMIT }),
    );
  }
  // Level-0 tiles hold 256 bins of 256 bp, so one tile covers 65536 bp.
  const tile = lengthBp === 0 || !input.manifest.capabilities.statisticsTiles ? null : await client.tile({ datasetRevision, recordId: record.id, level: 0, tileIndex: Math.floor(input.focusBp / (256 * 256)) });
  check();
  return { datasetRevision, recordId: record.id, record, focusBp: input.focusBp, detailBp, contextBp, detail, context, contextFeatures, tile, dataset, selectedFeatureId: input.selectedFeatureId ?? null, selectedRestrictionId: input.selectedRestrictionId ?? null, pauseTravel: input.pauseTravel ?? true };
}

export interface MergedFeatures {
  items: Feature[];
  /** True when any page reported more hits than it returned, so callers must fetch further pages. */
  incomplete: boolean;
}

/** Merges per-interval feature pages; a feature straddling the origin appears once. */
export function mergeFeaturePages(pages: readonly FeatureWindowPage[]): MergedFeatures {
  const seen = new Map<string, Feature>();
  let incomplete = false;
  for (const page of pages) {
    if (page.items.length < page.total) incomplete = true;
    for (const feature of page.items) if (!seen.has(feature.id)) seen.set(feature.id, feature);
  }
  return { items: [...seen.values()], incomplete };
}
