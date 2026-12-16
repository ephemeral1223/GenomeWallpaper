/**
 * HUD data model (task 05).
 *
 * One pure builder turns the real demo record (pBR322 / J01749.1) into every
 * number the static HUD shows. The renderer never computes statistics itself:
 * counts, fractions, restriction hits and annotation summaries all come from
 * `packages/core` (the single scientific implementation).
 */
import {
  ENZYME_CATALOG,
  ENZYME_CATALOG_VERSION,
  aminoAcid,
  assembleCdsSequence,
  atSkew,
  codonUsage,
  groupCdsUnits,
  translateCdsUnit,
  compositionStatistics,
  countBases,
  extractWindow,
  featureLabel,
  gcFraction,
  gcSkew,
  importFile,
  letterPercent,
  resistanceLinks,
  scanCatalog,
  summarizeAnnotations,
  windowIntervals,
  windowStart as centredWindowStart,
  type AnnotationSummary,
  type CdsTranslationResult,
  type Computation,
  type BaseCounts,
  type CompositionStatistics,
  type DerivedNumber,
  type Feature,
  type KmerCounts,
  type OrfResult,
  type ParsedDataset,
  type ParsedRecord,
  type RecordSummary,
  type RestrictionHit,
  type Topology,
  type ViewSnapshot,
} from '../../../../packages/core/src/index.ts';
import { complementChar } from '../../../../packages/core/src/alphabet.ts';
import type { ReferenceScenario } from '../harness/scenario.ts';

export interface BinPoint {
  /** 0-based start of the bin on the reference. */
  start: number;
  end: number;
  /** Bin centre, 0-based. */
  centre: number;
  gcFraction: number | null;
  gcSkew: number | null;
  atSkew: number | null;
  featureCount: number;
}

export interface EnzymeSummary {
  id: string;
  name: string;
  recognition: string;
  topCutOffset: number;
  bottomCutOffset: number;
  siteCount: number;
  nearest: RestrictionHit | null;
}

export interface DetailWindow {
  start: number;
  lengthBp: number;
  /** Reference-strand bases, 5'→3' of the reference. */
  sequence: string;
  /** Complement written 3'→5' under the reference, i.e. the other strand. */
  complement: string;
  intervals: Array<{ start: number; end: number }>;
}

export interface CdsPanel {
  unitId: string;
  featureId: string;
  gene: string;
  product: string | null;
  strand: string;
  /** 1-based inclusive display range of the unit's parts. */
  start1: number;
  end1: number;
  lengthBp: number;
  tableId: number;
  codonStart: number;
  codonCount: number;
  stopCodons: number;
  proteinPreview: string;
  importedProteinLength: number | null;
  matchesImported: boolean | null;
  partial: boolean;
  reasonCode: string | null;
  diagnosticCodes: string[];
  topCodons: Array<{ codon: string; aminoAcid: string; count: number }>;
}

export interface HudModel {
  datasetId: string;
  datasetRevision: string;
  recordId: string;
  recordName: string;
  accession: string | null;
  version: string | null;
  definition: string | null;
  /** Present only for the bundled demo dataset: `DEMO · pBR322 · J01749.1`. */
  demoLabel: string | null;
  lengthBp: number;
  topology: Topology;
  topologySource: string;
  strandedness: string;
  molecule: string;
  sourceFormat: string;
  /** Imported file name, shown as the data source of the record. */
  sourceFile: string | null;
  importerVersion: string;
  featureCount: number;
  annotation: AnnotationSummary;
  composition: CompositionStatistics;
  dinucleotide: KmerCounts;
  detail: DetailWindow;
  context: {
    start: number;
    lengthBp: number;
    intervals: Array<{ start: number; end: number }>;
    counts: BaseCounts;
    gcFraction: DerivedNumber;
    gcSkew: DerivedNumber;
    atSkew: DerivedNumber;
  };
  globalBins: BinPoint[];
  contextBins: BinPoint[];
  features: Feature[];
  contextFeatures: Feature[];
  contextFeatureTotal?: number;
  currentFeature: Feature | null;
  resistance: Array<{ featureId: string; label: string; text: string; key: string }>;
  restrictions: RestrictionHit[];
  enzymes: EnzymeSummary[];
  cds: CdsPanel | null;
  focusBase: { position1: number; base: string; complement: string; gcOfWindow: DerivedNumber };
  diagnostics: { info: number; warning: number; error: number };
  /** Every record of the committed dataset; record selection is a public action. */
  records: RecordSummary[];
  enzymeCatalogVersion: string;
  /** Hits whose recognition site falls inside the current context window. */
  contextRestrictions: RestrictionHit[];
  /** ORF candidates of the committed analysis revision; null before any snapshot. */
  orfs: Computation<OrfResult> | null;
}

const DEMO_SOURCE_ID = 'demo-pbr322';

function asText(sequence: Uint8Array): string {
  let out = '';
  for (let i = 0; i < sequence.length; i++) out += String.fromCharCode(sequence[i] ?? 65);
  return out;
}

function overlapsParts(parts: ReadonlyArray<{ start: number; end: number }>, start: number, end: number): boolean {
  return parts.some((p) => p.start < end && p.end > start);
}

function withinIntervals(intervals: ReadonlyArray<{ start: number; end: number }>, start: number, end: number): boolean {
  return intervals.some((iv) => iv.start < end && iv.end > start);
}

function numeric(value: DerivedNumber): number | null {
  return value.value;
}

// Input arrays belong to a committed immutable record/window. Weak keys let a
// dataset/record switch release these derived display values with its inputs.
const binsByFeatures = new WeakMap<Feature[], { reference: string; entries: Map<string, BinPoint[]> }>();
const cdsUnitsByFeatures = new WeakMap<Feature[], ReturnType<typeof groupCdsUnits>>();

function binSeries(
  reference: string,
  start: number,
  lengthBp: number,
  recordLengthBp: number,
  topology: Topology,
  binCount: number,
  features: Feature[],
): BinPoint[] {
  let owner = binsByFeatures.get(features);
  if (!owner || owner.reference !== reference) {
    owner = { reference, entries: new Map() };
    binsByFeatures.set(features, owner);
  }
  const cache = owner.entries;
  const key = `${start}:${lengthBp}:${recordLengthBp}:${topology}:${binCount}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const bins: BinPoint[] = [];
  const size = Math.max(1, Math.ceil(lengthBp / binCount));
  const annotated = features.filter((f) => f.type !== 'source');
  const featureCounts = new Array<number>(Math.ceil(lengthBp / size)).fill(0);
  const plotIntervals = windowIntervals(start, lengthBp, recordLengthBp, topology);
  // Count each logical object once per bin, including split/origin parts.
  // This runs in the Worker over the complete overlap set, never a UI page.
  for (const feature of annotated) {
    const touched = new Set<number>();
    let displayOffset = 0;
    for (const interval of plotIntervals) {
      for (const part of feature.parts) {
        const left = Math.max(part.start, interval.start);
        const right = Math.min(part.end, interval.end);
        if (right <= left) continue;
        const first = Math.floor((displayOffset + left - interval.start) / size);
        const last = Math.floor((displayOffset + right - interval.start - 1) / size);
        for (let bin = first; bin <= last; bin++) touched.add(bin);
      }
      displayOffset += interval.end - interval.start;
    }
    for (const bin of touched) featureCounts[bin]!++;
  }
  let offset = 0;
  let guard = 0;
  while (offset < lengthBp && guard < binCount + 1) {
    const take = Math.min(size, lengthBp - offset);
    const windowStart = ((start + offset) % recordLengthBp + recordLengthBp) % recordLengthBp;
    const seq = extractWindow(reference, windowStart, take, recordLengthBp, topology);
    const counts = countBases(seq);
    // Offsets are relative to the plotted window (0..lengthBp), so a context
    // series renders left-to-right no matter where the window starts.
    bins.push({
      start: offset,
      end: offset + take,
      centre: offset + take / 2,
      gcFraction: numeric(gcFraction(counts)),
      gcSkew: numeric(gcSkew(counts)),
      atSkew: numeric(atSkew(counts)),
      featureCount: featureCounts[bins.length] ?? 0,
    });
    offset += take;
    guard++;
  }
  cache.set(key, bins);
  if (cache.size > 2) cache.delete(cache.keys().next().value!);
  return bins;
}

function codonStart(feature: Feature | undefined): number {
  const raw = feature?.qualifiers['codon_start']?.[0];
  const n = raw ? Number(raw) : 1;
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

function tableId(feature: Feature | undefined): number {
  const raw = feature?.qualifiers['transl_table']?.[0];
  const n = raw ? Number(raw) : 1;
  return n === 11 ? 11 : 1;
}

/**
 * Pick the CDS unit closest to the focus and describe it from core results
 * only: assembly, translation and codon statistics all come from
 * packages/core, so the panel cannot disagree with the engine.
 */
function buildCdsPanel(
  features: Feature[],
  reference: string,
  datasetRevision: string,
  recordId: string,
  focusBp: number,
): CdsPanel | null {
  let units = cdsUnitsByFeatures.get(features);
  if (!units) { units = groupCdsUnits(features); cdsUnitsByFeatures.set(features, units); }
  if (units.length === 0) return null;
  const distance = (unitFeatures: Feature[]): number =>
    Math.min(...unitFeatures.map((f) => Math.min(...f.parts.map((p) => (focusBp < p.start ? p.start - focusBp : focusBp >= p.end ? focusBp - p.end + 1 : 0)))));
  const ordered = [...units].sort((a, b) => distance(a.features) - distance(b.features));
  const unit = ordered[0]!;
  const primary = unit.features[0]!;
  // The declared /transl_table decides; the panel only displays what core
  // resolved, so a table the engine cannot derive stays visible as such.
  const translation: CdsTranslationResult = translateCdsUnit(unit, reference, datasetRevision, recordId);
  const tid = translation.tableId ?? 1;
  const supportedTable = tid === 1 || tid === 11;
  const assembly = assembleCdsSequence(unit, reference);
  const usage =
    assembly.sequence === null || !supportedTable ? null : codonUsage(assembly.sequence, tid as 1 | 11);
  const protein = translation.importedProtein ?? translation.derivedProtein ?? '';
  const parts = unit.features.flatMap((f) => f.parts);
  const start = Math.min(...parts.map((p) => p.start));
  const end = Math.max(...parts.map((p) => p.end));
  const matchesImported =
    translation.importedProtein === null || translation.derivedProtein === null
      ? null
      : translation.importedProtein === translation.derivedProtein;
  const topCodons = usage
    ? Object.entries(usage.counts)
        .map(([codon, count]) => ({
          codon,
          aminoAcid: aminoAcid(codon, tid as 1 | 11) ?? '?',
          count,
        }))
        .sort((a, b) => b.count - a.count || a.codon.localeCompare(b.codon))
        .slice(0, 6)
    : [];
  return {
    unitId: translation.unitId,
    featureId: primary.id,
    gene: (primary.qualifiers['gene']?.[0] ?? primary.label) || primary.id,
    product: primary.qualifiers['product']?.[0] ?? null,
    strand: primary.strand,
    start1: start + 1,
    end1: end,
    lengthBp: parts.reduce((sum, p) => sum + (p.end - p.start), 0),
    tableId: tid,
    codonStart: codonStart(primary),
    codonCount: usage?.totalCodons ?? 0,
    stopCodons: usage?.stopCodons ?? 0,
    proteinPreview: protein.slice(0, 48),
    importedProteinLength: translation.importedProtein?.length ?? null,
    matchesImported,
    partial: translation.isPartial,
    reasonCode: translation.reasonCode,
    diagnosticCodes: translation.diagnosticCodes,
    topCodons,
  };
}

/**
 * One row per distinct imported evidence text. A single feature repeats the same
 * wording across /gene, /label and /product; showing it four times would read as
 * four independent annotations.
 */
function dedupeResistance(
  links: Array<{ featureId: string; label: string; text: string; key: string }>,
): Array<{ featureId: string; label: string; text: string; key: string }> {
  const seen = new Set<string>();
  const rows: Array<{ featureId: string; label: string; text: string; key: string }> = [];
  for (const link of links) {
    const signature = link.text.trim().toLowerCase();
    if (seen.has(signature)) continue;
    seen.add(signature);
    rows.push(link);
  }
  return rows;
}

function nearestHit(hits: RestrictionHit[], focus: number): RestrictionHit | null {
  let best: RestrictionHit | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const hit of hits) {
    const distance = Math.abs(hit.recognitionStart - focus);
    if (distance < bestDistance) {
      best = hit;
      bestDistance = distance;
    }
  }
  return best;
}

export interface HudInput {
  /** File name drives format detection (GenBank .gb / FASTA .fa / GFF3 .gff3). */
  fileName?: string;
  sourceId?: string;
}

/** Build the full HUD model from sequence text (pure; no DOM, no IO). */
export function buildHudModel(genbank: string, scenario: ReferenceScenario, input: HudInput = {}): HudModel {
  const imported = importFile(
    new TextEncoder().encode(genbank),
    input.fileName ?? 'pbr322-j01749.1.gb',
    input.sourceId ?? DEMO_SOURCE_ID,
  );
  if (imported.status !== 'success') {
    throw new Error(
      'fixture did not import: ' + imported.diagnostics.map((d) => d.code).join(','),
    );
  }
  return buildHudModelFromDataset(imported.dataset, scenario);
}

export function buildHudModelFromDataset(dataset: ParsedDataset, scenario: ReferenceScenario, recordId?: string): HudModel {
  const record: ParsedRecord | undefined = recordId ? dataset.records.find(r => r.summary.id === recordId) : dataset.records[0];
  if (!record) throw new Error('demo fixture has no record');
  const reference = asText(record.sequence);
  const summary = record.summary;
  const topology = summary.topology;
  const lengthBp = summary.lengthBp;
  // Short records must render, not throw: clamp the requested focus and the
  // windows to the record (task 05 §4/7; visual-spec §5 short-record rule).
  const focusBp = lengthBp > 0 ? Math.min(Math.max(scenario.focusBp, 0), lengthBp - 1) : 0;
  const detailWindowBp = Math.min(scenario.detailWindowBp, Math.max(lengthBp, 1));
  const contextWindowBp = Math.min(scenario.contextWindowBp, Math.max(lengthBp, 1));

  const composition = compositionStatistics(reference, topology);
  const dinucleotide =
    composition.kmers.find((k) => k.k === 2) ?? { k: 2 as const, counts: {}, validItems: 0, skippedAmbiguousItems: 0 };
  const annotation = summarizeAnnotations(record.features, summary.annotationStatus);

  const detailStart = centredWindowStart(focusBp, detailWindowBp, lengthBp, topology);
  const detailIntervals = windowIntervals(detailStart, detailWindowBp, lengthBp, topology);
  const detailSequence = extractWindow(reference, detailStart, detailWindowBp, lengthBp, topology);
  const detailComplement = [...detailSequence].map((ch) => complementChar(ch)).join('');

  const contextStart = centredWindowStart(focusBp, contextWindowBp, lengthBp, topology);
  const contextIntervals = windowIntervals(contextStart, contextWindowBp, lengthBp, topology);
  const contextSequence = extractWindow(reference, contextStart, contextWindowBp, lengthBp, topology);
  const contextCounts = countBases(contextSequence);

  // A `source` feature spans the whole record: it is record metadata, not a
  // local annotation, so it never occupies the current/neighbourhood lists.
  const contextFeatures = record.features.filter(
    (f) =>
      f.type !== 'source' &&
      f.parts.some((part) => withinIntervals(contextIntervals, part.start, part.end)),
  );
  const currentFeature =
    record.features.find(
      (f) => f.type !== 'source' && f.parts.some((p) => p.start <= focusBp && p.end > focusBp),
    ) ?? null;

  const restrictions = scanCatalog(ENZYME_CATALOG, reference, {
    recordId: summary.id,
    topology,
  });

  const enzymes: EnzymeSummary[] = ENZYME_CATALOG.map((enzyme) => {
    const hits = restrictions.filter((h) => h.enzymeId === enzyme.id);
    return {
      id: enzyme.id,
      name: enzyme.name,
      recognition: enzyme.recognitionIupac,
      topCutOffset: enzyme.topCutOffset,
      bottomCutOffset: enzyme.bottomCutOffset,
      siteCount: hits.length,
      nearest: nearestHit(hits, scenario.focusBp),
    };
  });

  // Local enzyme count is the context window only; the record-wide scan stays
  // available as the global count so the two are never confused.
  const contextRestrictions = restrictions.filter((hit) =>
    withinIntervals(contextIntervals, hit.recognitionStart, hit.recognitionStart + Math.max(1, hit.recognitionLengthBp)),
  );

  const focusBase = reference[focusBp] ?? 'N';
  const version = record.rawMetadata['VERSION']?.[0] ?? null;
  const sourceFile = dataset.manifest.sourceFiles[0] ?? null;
  // The bundled demo is identified by its source file id: the dataset id is a
  // content hash and says nothing about provenance.
  const demoLabel =
    sourceFile?.id === DEMO_SOURCE_ID
      ? `DEMO · pBR322${version ? ` · ${version}` : ''}`
      : sourceFile?.id === 'fixture-dense' ? 'TEST FIXTURE · dense annotations' : null;

  return {
    datasetId: dataset.manifest.datasetId,
    datasetRevision: dataset.manifest.datasetRevision,
    recordId: summary.id,
    recordName: summary.name,
    accession: summary.accession,
    version,
    definition: record.rawMetadata['DEFINITION']?.[0] ?? null,
    demoLabel,
    lengthBp,
    topology,
    topologySource: summary.topologySource,
    strandedness: summary.strandedness,
    molecule: summary.molecule,
    sourceFormat: sourceFile?.format ?? 'genbank',
    sourceFile: sourceFile?.displayName ?? null,
    importerVersion: dataset.manifest.importerVersion,
    featureCount: record.features.length,
    annotation,
    composition,
    dinucleotide,
    detail: {
      start: detailStart,
      lengthBp: detailWindowBp,
      sequence: detailSequence,
      complement: detailComplement,
      intervals: detailIntervals,
    },
    context: {
      start: contextStart,
      lengthBp: contextWindowBp,
      intervals: contextIntervals,
      counts: contextCounts,
      gcFraction: gcFraction(contextCounts),
      gcSkew: gcSkew(contextCounts),
      atSkew: atSkew(contextCounts),
    },
    globalBins: binSeries(reference, 0, lengthBp, lengthBp, topology, 24, record.features),
    contextBins: binSeries(
      reference,
      contextStart,
      contextWindowBp,
      lengthBp,
      topology,
      32,
      record.features,
    ),
    features: record.features,
    contextFeatures,
    currentFeature,
    resistance: dedupeResistance(
      resistanceLinks(record.features).map((link) => {
        const feature = record.features.find((f) => f.id === link.featureId);
        return {
          featureId: link.featureId,
          label: feature ? featureLabel(feature) : link.featureId,
          text: link.originalText,
          key: link.qualifierKey,
        };
      }),
    ),
    restrictions,
    enzymes,
    cds: buildCdsPanel(record.features, reference, dataset.manifest.datasetRevision, summary.id, focusBp),
    focusBase: {
      position1: focusBp + 1,
      base: focusBase,
      complement: complementChar(focusBase),
      gcOfWindow: gcFraction(contextCounts),
    },
    diagnostics: dataset.manifest.diagnosticSummary,
    records: dataset.manifest.records,
    enzymeCatalogVersion: ENZYME_CATALOG_VERSION,
    contextRestrictions,
    orfs: null,
  };
}

/** Presentation of one committed snapshot; global values are cached in the worker. */
export function hudFromSnapshot(base: HudModel, snapshot: ViewSnapshot, reference: string, overlappingFeatures: Feature[]): HudModel {
  const state = snapshot.state;
  const sequence = asText(snapshot.detail.sequence);
  const start = snapshot.detail.intervals[0]?.start ?? 0;
  const contextStart = snapshot.contextIntervals[0]?.start ?? 0;
  const counts = snapshot.contextStatistics.counts;
  const contextLength = snapshot.contextIntervals.reduce((n, iv) => n + iv.end - iv.start, 0);
  return {
    ...base,
    detail: { start, lengthBp: sequence.length, sequence, complement: [...sequence].map(complementChar).join(''), intervals: snapshot.detail.intervals },
    context: { start: contextStart, lengthBp: contextLength, intervals: snapshot.contextIntervals, counts, gcFraction: gcFraction(counts), gcSkew: gcSkew(counts), atSkew: atSkew(counts) },
    contextFeatures: snapshot.contextFeatures.items.filter(f => f.type !== 'source'),
    contextFeatureTotal: overlappingFeatures.filter(f => f.type !== 'source').length,
    currentFeature: base.features.find(f => f.type !== 'source' && f.parts.some(p => p.start <= state.focusBp && p.end > state.focusBp)) ?? null,
    contextBins: binSeries(reference, contextStart, contextLength, base.lengthBp, base.topology, 32, overlappingFeatures),
    cds: buildCdsPanel(base.features, reference, base.datasetRevision, base.recordId, state.focusBp),
    enzymes: base.enzymes.map(e => ({ ...e, nearest: nearestHit(base.restrictions.filter(h => h.enzymeId === e.id), state.focusBp) })),
    focusBase: { position1: state.focusBp + 1, base: reference[state.focusBp] ?? 'N', complement: complementChar(reference[state.focusBp] ?? 'N'), gcOfWindow: gcFraction(counts) },
    contextRestrictions: snapshot.contextRestrictions.items,
    orfs: snapshot.orfs,
  };
}

/**
 * Per-letter percentage used by the composition columns. The denominator is
 * the record length, so all rows sum to 100% (ambiguous letters included).
 * `letterPercent` already returns percentage units — do not rescale.
 */
export function letterPercents(counts: BaseCounts): Array<{ letter: string; count: number; percent: number | null }> {
  const rows: Array<{ letter: string; count: number; percent: number | null }> = [];
  const bases: Array<[string, 'a' | 't' | 'g' | 'c']> = [
    ['A', 'a'],
    ['T', 't'],
    ['G', 'g'],
    ['C', 'c'],
  ];
  for (const [letter, key] of bases) {
    rows.push({ letter, count: counts[key], percent: letterPercent(letter, counts).value });
  }
  rows.push({ letter: 'N', count: counts.ambiguous, percent: letterPercent('N', counts).value });
  return rows;
}

/** 16 dinucleotide cells ordered ACGT × ACGT (frequency of valid windows). */
export function dinucleotideCells(dinucleotide: KmerCounts): Array<{ key: string; fraction: number; count: number }> {
  const order = ['A', 'C', 'G', 'T'];
  const cells: Array<{ key: string; fraction: number; count: number }> = [];
  for (const first of order) {
    for (const second of order) {
      const key = first + second;
      const count = dinucleotide.counts[key] ?? 0;
      cells.push({ key, count, fraction: dinucleotide.validItems > 0 ? count / dinucleotide.validItems : 0 });
    }
  }
  return cells;
}
