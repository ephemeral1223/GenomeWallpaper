/**
 * CDS translation units (task 03).
 *
 * Per `docs/scientific-contract.md` §5.3 and the interface contract:
 *   - translation units group CDS features: same Parent → one aggregate unit;
 *     multi-Parent CDS participates in each Parent's unit; independent CDS has
 *     parentId=null. Unit count is separate from gene/CDS entity counts.
 *   - the 5'→3' segment order is the one the imported location tree declares
 *     (`biologicalPartOrder`), never the reference-coordinate order: a CDS that
 *     wraps the origin starts at the higher coordinate.
 *   - GFF3 phase is *not* a per-segment discard prefix. First (5′) segment's
 *     own phase skips that many bases; each later segment's expected phase is
 *     `(3 - joined.length % 3) % 3` and the full segment is appended.
 *   - GenBank applies codon_start-1 to the start of the joined sequence and
 *     honours /transl_table (absent → table 1, recorded as the assumption).
 *   - Local derivation supports only tables 1/11; any other table keeps its
 *     metadata and returns unavailable instead of being read as table 1.
 *   - pseudo, transl_except, ribosomal_slippage and an unsupported location
 *     extraction return unavailable; the imported protein is always preserved.
 *   - a complete CDS is checked for start codon, in-frame terminal stop and no
 *     internal stop; failing checks are reported, never silently "repaired".
 */
import type { CdsTranslationResult, Feature, Strand } from '../types.ts';
import { reverseComplement } from '../alphabet.ts';
import { aminoAcid, isStart, type GeneticTableId } from './genetic-codes.ts';

export interface CdsSegment {
  start: number;
  end: number;
  phase: 0 | 1 | 2 | null;
  strand: Strand;
  /** Segments split by the same source part (circular wrap) share one key. */
  groupKey: string | null;
  /** True when this segment continues the previous segment of its group. */
  continuation: boolean;
  /** Rank of the owning feature inside the unit (5'-most first). */
  featureRank: number;
  /** Position of the owning part in the feature's 5'→3' order. */
  bioIndex: number;
  /** Position inside a group when one part wraps the origin (0 or 1). */
  subIndex: number;
  /** The reference sequence before this part is missing (partial 5'/3' end). */
  partialStart: boolean;
  partialEnd: boolean;
}

export interface CdsUnit {
  parentId: string | null;
  featureIds: string[];
  features: Feature[];
}

/** Collect CDS translation units for a record. */
export function groupCdsUnits(features: Feature[]): CdsUnit[] {
  const cds = features.filter((f) => f.type === 'CDS');
  const byParent = new Map<string, Feature[]>();
  const independents: Feature[] = [];
  for (const f of cds) {
    if (f.parentIds.length === 0) {
      independents.push(f);
    } else {
      for (const p of f.parentIds) {
        const arr = byParent.get(p) ?? [];
        arr.push(f);
        byParent.set(p, arr);
      }
    }
  }
  const units: CdsUnit[] = [];
  for (const [parentId, fs] of byParent) {
    units.push({ parentId, featureIds: uniqueIds(fs), features: fs });
  }
  for (const f of independents) {
    units.push({ parentId: null, featureIds: [f.id], features: [f] });
  }
  return units;
}

function uniqueIds(fs: Feature[]): string[] {
  return [...new Set(fs.map((f) => f.id))];
}

/** Map each part index to its 5'→3' position; declared order wins over coords. */
function biologicalPositions(feature: Feature): Map<number, number> {
  const positions = new Map<number, number>();
  const order = feature.biologicalPartOrder;
  if (order && order.length === feature.parts.length) {
    order.forEach((partIndex, position) => positions.set(partIndex, position));
  } else {
    feature.parts.forEach((_, index) => positions.set(index, index));
  }
  return positions;
}

/** Collect biological segments (phase-bearing, coords from sourceParts/parts). */
export function cdsSegments(feature: Feature, featureRank = 0): CdsSegment[] {
  const positions = biologicalPositions(feature);
  const segments: CdsSegment[] = [];

  const push = (partIndex: number, phase: 0 | 1 | 2 | null, groupKey: string | null, subIndex: number): void => {
    const part = feature.parts[partIndex];
    if (!part) return;
    segments.push({
      start: part.start,
      end: part.end,
      phase,
      strand: part.strand,
      groupKey,
      continuation: subIndex > 0,
      featureRank,
      bioIndex: positions.get(partIndex) ?? partIndex,
      subIndex,
      partialStart: part.partialStart,
      partialEnd: part.partialEnd,
    });
  };

  if (feature.sourceParts && feature.sourceParts.length > 0) {
    for (const sp of feature.sourceParts) {
      // One source line may cover two display parts when it wraps the origin
      // of a circular record; every part belongs to the same CDS segment.
      [...sp.partIndices].sort((a, b) => (positions.get(a) ?? a) - (positions.get(b) ?? b)).forEach((partIndex, subIndex) => {
        push(partIndex, subIndex === 0 ? sp.phase : null, `${feature.id}:${sp.id}`, subIndex);
      });
    }
  } else {
    feature.parts.forEach((_, partIndex) => {
      const part = feature.parts[partIndex]!;
      push(partIndex, part.phase, null, 0);
    });
  }
  return segments;
}

function segmentSequence(reference: string, seg: CdsSegment): string {
  const slice = reference.slice(seg.start, seg.end);
  return seg.strand === '-' ? reverseComplement(slice) : slice;
}

/** Assembled coding sequence of one unit, 5'→3' in biological order. */
export interface CdsAssembly {
  /** Null when the segments cannot be joined into one reading frame. */
  sequence: string | null;
  strand: Strand;
  segments: CdsSegment[];
  /** 5' end of the molecule is outside the imported feature. */
  partialStart: boolean;
  /** 3' end of the molecule is outside the imported feature. */
  partialEnd: boolean;
  /** Assembled length is not a multiple of three, or an end is partial. */
  partial: boolean;
  reasonCode: string | null;
  mixedStrand: boolean;
}

/** Rank features 5'-most first; used when a unit spans several features. */
function orderFeatures(features: Feature[], strand: Strand): Feature[] {
  const key = (f: Feature): number => {
    const positions = biologicalPositions(f);
    let firstPartIndex = 0;
    for (const [partIndex, position] of positions) if (position === 0) firstPartIndex = partIndex;
    const start = f.parts[firstPartIndex]?.start ?? 0;
    return strand === '-' ? -start : start;
  };
  return [...features].sort((a, b) => key(a) - key(b));
}

/**
 * Join the segments of a unit into its coding sequence. This is the single
 * implementation of phase/codon_start handling; translation and codon
 * statistics both consume it, so they can never disagree.
 */
export function assembleCdsSequence(unit: CdsUnit, reference: string): CdsAssembly {
  const { strand, mixed } = dominantStrand(unit.features);
  const allSegs: CdsSegment[] = [];
  orderFeatures(unit.features, strand).forEach((f, rank) => {
    allSegs.push(...cdsSegments(f, rank));
  });
  const ordered = orderSegments(allSegs);
  const hasPhase = ordered.some((s) => s.phase !== null);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  // A missing end is a property of the biological 5'/3' end, so a minus-strand
  // feature's partial 5' marker sits on its higher reference coordinate.
  const partialStart = first ? (strand === '-' ? first.partialEnd : first.partialStart) : false;
  const partialEnd = last ? (strand === '-' ? last.partialStart : last.partialEnd) : false;
  const tail = (sequence: string | null, reasonCode: string | null): CdsAssembly => ({
    sequence,
    strand,
    segments: ordered,
    partialStart,
    partialEnd,
    partial: sequence === null || sequence.length % 3 !== 0 || partialStart || partialEnd,
    reasonCode,
    mixedStrand: mixed,
  });

  let assembled: string;
  if (hasPhase) {
    assembled = '';
    for (let i = 0; i < ordered.length; i++) {
      const seg = ordered[i]!;
      const seq = segmentSequence(reference, seg);
      if (i === 0) {
        const p = seg.phase ?? 0;
        assembled = seq.slice(p);
      } else if (seg.continuation) {
        // Continuation of the previous segment: phase is already applied.
        assembled += seq;
      } else {
        const expected = (3 - (assembled.length % 3)) % 3;
        if (seg.phase !== expected) {
          return tail(null, 'PHASE_INCONSISTENT');
        }
        assembled += seq;
      }
    }
  } else {
    assembled = ordered.map((s) => segmentSequence(reference, s)).join('');
    const codonStart = unitCodonStart(unit.features);
    if (codonStart > 1) assembled = assembled.slice(codonStart - 1);
  }

  return tail(assembled, null);
}

/** Codon statistics over an assembled coding sequence. */
export interface CodonUsage {
  /** Uppercase codon -> count; ambiguous codons are excluded. */
  counts: Record<string, number>;
  /** Complete triplets examined. */
  totalCodons: number;
  /** Triplets containing a non-ACGT base (never counted as a codon). */
  skippedAmbiguousCodons: number;
  /** Trailing bases that do not fill a codon. */
  leftoverBases: number;
  /** In-frame stop codons (terminal stop included). */
  stopCodons: number;
  tableId: GeneticTableId;
}

const AMBIGUOUS_SET = new Set(['N', 'R', 'Y', 'S', 'W', 'K', 'M', 'B', 'D', 'H', 'V']);

export function codonUsage(sequence: string, tableId: GeneticTableId): CodonUsage {
  const counts: Record<string, number> = {};
  let totalCodons = 0;
  let skippedAmbiguousCodons = 0;
  let stopCodons = 0;
  const complete = Math.floor(sequence.length / 3);
  for (let i = 0; i < complete; i++) {
    const codon = sequence.slice(i * 3, i * 3 + 3).toUpperCase();
    if ([...codon].some((ch) => AMBIGUOUS_SET.has(ch) || !'ACGT'.includes(ch))) {
      skippedAmbiguousCodons++;
      continue;
    }
    counts[codon] = (counts[codon] ?? 0) + 1;
    totalCodons++;
    if (aminoAcid(codon, tableId) === '*') stopCodons++;
  }
  return {
    counts,
    totalCodons,
    skippedAmbiguousCodons,
    leftoverBases: sequence.length - complete * 3,
    stopCodons,
    tableId,
  };
}

/** Translate a unit into a `CdsTranslationResult`. */
export function translateCdsUnit(
  unit: CdsUnit,
  reference: string,
  datasetRevision: string,
  recordId: string,
  tableId?: GeneticTableId,
): CdsTranslationResult {
  const assembly = assembleCdsSequence(unit, reference);
  const declaredTable = declaredTranslationTable(unit.features);
  // Absent /transl_table is the INDC default assumption, not a silent guess:
  // it is reported as table 1 and recorded in the result.
  const effectiveTable = declaredTable ?? tableId ?? 1;
  const supported = effectiveTable === 1 || effectiveTable === 11;

  const imported = resolveImportedProtein(unit.features);
  const diags: string[] = [];
  if (imported.conflict) diags.push('IMPORTED_TRANSLATION_CONFLICT');
  if (assembly.mixedStrand) diags.push('MIXED_STRAND');

  const base = {
    datasetRevision,
    recordId,
    unitId: unitId(unit, recordId),
    featureIds: unit.featureIds,
    parentId: unit.parentId,
    importedProtein: imported.protein,
    tableId: effectiveTable,
  };

  const unsupported = unsupportedReason(unit.features);
  if (!supported || unsupported !== null || assembly.sequence === null) {
    const reasonCode = !supported ? 'UNSUPPORTED_TRANSLATION_TABLE' : (unsupported ?? assembly.reasonCode);
    if (reasonCode) diags.push(reasonCode);
    return {
      ...base,
      derivedProtein: null,
      derivedStatus: 'unavailable',
      isPartial: assembly.partial,
      reasonCode,
      diagnosticCodes: [...new Set(diags)],
    };
  }

  const transl = translateAssembled(assembly.sequence, effectiveTable as GeneticTableId, {
    applyStartM: !assembly.partialStart,
    complete: !assembly.partial,
  });
  diags.push(...transl.diagnosticCodes);
  if (
    imported.protein !== null &&
    transl.protein !== null &&
    normalizeComparedProtein(imported.protein) !== normalizeComparedProtein(transl.protein)
  ) {
    diags.push('IMPORTED_TRANSLATION_MISMATCH');
  }

  return {
    ...base,
    derivedProtein: transl.protein,
    derivedStatus: transl.status,
    isPartial: assembly.partial,
    reasonCode: transl.reasonCode,
    diagnosticCodes: [...new Set(diags)],
  };
}

/**
 * Order segments 5'→3'. `biologicalPartOrder` already expresses that order for
 * both strands (the minus case is reversed at import time), so segments are
 * never re-sorted by reference coordinates: a CDS that wraps the origin or a
 * declared `join(7..9,1..6)` keeps the imported reading order.
 */
function orderSegments(segs: CdsSegment[]): CdsSegment[] {
  const sorted = [...segs].sort(
    (a, b) => a.featureRank - b.featureRank || a.bioIndex - b.bioIndex || a.subIndex - b.subIndex,
  );
  const out: CdsSegment[] = [];
  let groupKey: string | null = null;
  let declared: 0 | 1 | 2 | null = null;
  for (const seg of sorted) {
    const sameGroup = seg.groupKey !== null && seg.groupKey === groupKey;
    if (!sameGroup) {
      groupKey = seg.groupKey;
      declared = seg.phase;
      out.push({ ...seg, phase: declared, continuation: false });
    } else {
      out.push({ ...seg, phase: null, continuation: true });
    }
  }
  return out;
}

function dominantStrand(features: Feature[]): { strand: Strand; mixed: boolean } {
  let hasPlus = false;
  let hasMinus = false;
  for (const f of features) {
    if (f.strand === '-') hasMinus = true;
    else if (f.strand === '+') hasPlus = true;
  }
  // Prefer '-' when the unit contains any minus-strand segment (legacy
  // behaviour retained for compatibility); a unit with BOTH strands is
  // ambiguous and reported via the MIXED_STRAND diagnostic.
  return { strand: hasMinus ? '-' : '+', mixed: hasPlus && hasMinus };
}

function unitId(unit: CdsUnit, recordId: string): string {
  const id = unit.parentId ?? 'indep-' + unit.featureIds.join('+');
  return `${recordId}:unit:${id}`;
}

function unitCodonStart(features: Feature[]): number {
  for (const f of features) {
    const v = f.qualifiers['codon_start']?.[0];
    if (v) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 1) return n;
    }
  }
  return 1;
}

function declaredTranslationTable(features: Feature[]): number | null {
  for (const f of features) {
    const v = f.qualifiers['transl_table']?.[0];
    if (v) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 1 && n <= 33) return n;
    }
  }
  return null;
}

/** Imported features that must not be translated as a plain CDS. */
function unsupportedReason(features: Feature[]): string | null {
  for (const f of features) {
    const q = f.qualifiers;
    if (q['pseudo'] || q['pseudogene']) return 'PSEUDOGENE';
    if (q['transl_except']) return 'TRANSL_EXCEPT';
    if (q['ribosomal_slippage']) return 'RIBOSOMAL_SLIPPAGE';
    if (f.extractionStatus === 'unsupported') return 'UNSUPPORTED_LOCATION';
  }
  return null;
}

function resolveImportedProtein(features: Feature[]): { protein: string | null; conflict: boolean } {
  const vals: string[] = [];
  for (const f of features) {
    const ts = f.qualifiers['translation'];
    if (ts) for (const t of ts) vals.push(t);
  }
  if (vals.length === 0) return { protein: null, conflict: false };
  const norm = vals.map(normalizeComparedProtein);
  const first = norm[0]!;
  const conflict = norm.some((v) => v !== first);
  if (conflict) return { protein: null, conflict: true };
  return { protein: cleanDisplayProtein(vals[0]!), conflict: false };
}

export function normalizeComparedProtein(p: string): string {
  const noWs = p.replace(/\s+/g, '');
  if (noWs.endsWith('*')) return noWs.slice(0, -1);
  return noWs;
}

export function cleanDisplayProtein(p: string): string {
  return normalizeComparedProtein(p);
}

interface TranslationOutcome {
  protein: string | null;
  status: 'ready' | 'unavailable';
  reasonCode: string | null;
  diagnosticCodes: string[];
}

interface TranslateOptions {
  /** Only a complete 5' end may turn the first codon into M. */
  applyStartM: boolean;
  /** Complete CDS: start, terminal stop and no internal stop are required. */
  complete: boolean;
}

function translateAssembled(
  assembled: string,
  tableId: GeneticTableId,
  options: TranslateOptions,
): TranslationOutcome {
  if (assembled.length < 3) {
    return { protein: null, status: 'unavailable', reasonCode: 'TOO_SHORT', diagnosticCodes: ['TOO_SHORT'] };
  }
  const full = Math.floor(assembled.length / 3);
  let protein = '';
  for (let i = 0; i < full; i++) {
    const codon = assembled.slice(i * 3, i * 3 + 3);
    const aa = aminoAcid(codon, tableId);
    if (aa === null) {
      return {
        protein: null,
        status: 'unavailable',
        reasonCode: 'AMBIGUOUS_CODON',
        diagnosticCodes: ['AMBIGUOUS_CODON'],
      };
    }
    protein += aa;
  }

  const diagnostics: string[] = [];
  const firstCodon = assembled.slice(0, 3);
  const lastCodon = assembled.slice((full - 1) * 3, full * 3);
  if (options.complete) {
    if (!isStart(firstCodon, tableId)) diagnostics.push('CDS_FIRST_CODON_NOT_START');
    if (aminoAcid(lastCodon, tableId) !== '*') diagnostics.push('CDS_NO_TERMINAL_STOP');
    for (let i = 1; i < full - 1; i++) {
      if (aminoAcid(assembled.slice(i * 3, i * 3 + 3), tableId) === '*') {
        diagnostics.push('CDS_INTERNAL_STOP');
        break;
      }
    }
  }
  // The NCBI Starts table applies to the first codon only; the same codon
  // further inside keeps its ordinary amino acid.
  if (options.applyStartM && isStart(firstCodon, tableId)) {
    protein = 'M' + protein.slice(1);
  }
  if (protein.endsWith('*')) protein = protein.slice(0, -1);
  return { protein, status: 'ready', reasonCode: null, diagnosticCodes: diagnostics };
}
