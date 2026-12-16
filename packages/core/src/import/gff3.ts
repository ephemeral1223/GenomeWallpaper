/**
 * GFF3 feature parser (per `docs/scientific-contract.md` §4 and task-02 GFF3
 * section).
 *
 *   - 9 tab-separated columns: seqid source type start end score strand phase attributes
 *   - attributes are split structurally on `;` first, then each value is
 *     percent-decoded (so a `%3B`/`%3D`/`%09` inside a value is not re-split)
 *   - ID / Parent / Name are case-sensitive; ID keeps multiple legal lines
 *     merged into one logical feature; a parent may appear after its child (the
 *     file-end pass checks orphan Parent, parent cycles and conflicting IDs)
 *   - seqid is matched exactly (never "chr1 = 1" guessing, never version-stripped)
 *   - phase is required 0|1|2 on CDS and preserved in `SourceFeaturePart`;
 *     a wrap (cross-origin) puts the phase only in the source part, never
 *     mirrored into each display `FeaturePart`
 *   - circular N=1000 950..1050 → two display segments [949,1000)+[0,50) length
 *     101; the same input as linear fails with OUT_OF_BOUNDS (never silently
 *     clamped)
 *   - reachable `##sequence-region` gives the declared length; embedded
 *     `##FASTA` provides sequence (self-contained GFF3); without either there is
 *     nothing to anchor coordinates on, which is an error
 */
import type {
  Diagnostic,
  Feature,
  FeaturePart,
  LocationNode,
  Strand,
  Topology,
} from '../types.ts';
import { ImportError, error, warning } from './errors.ts';
import { externalToInternal } from './../coordinates.ts';
import { windowIntervals } from './../window.ts';

export interface Gff3Record {
  seqid: string;
  sequence: string;
  lengthBp: number;
  topology: Topology;
  strandedness: 'unknown';
  features: Feature[];
  rawMetadata: Record<string, string[]>;
  sourceLines: number;
}

export interface Gff3Options {
  /** Per-seqid topology override (GFF3 itself carries no topology). */
  topologies?: Record<string, Topology>;
  /** Explicit sequence per seqid (used when no embedded ##FASTA). */
  sequences?: Record<string, string>;
}

interface RawFeatureLine {
  line: number;
  seqid: string;
  source: string;
  type: string;
  start: number;
  end: number;
  score: string;
  strand: string;
  phase: string;
  id: string | null;
  parents: string[];
  attrs: Record<string, string[]>;
}

/** Percent-decoding only: '+' is a literal character in GFF3, not a space. */
function percentDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function parseAttributes(attrText: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!attrText || attrText === '.') return out;
  // structural split first: top-level `;` (a `%3B` inside a value is not split)
  for (const token of attrText.split(';')) {
    const eq = token.indexOf('=');
    if (eq < 0) continue;
    const key = token.slice(0, eq).trim();
    if (key.length === 0) continue;
    // Structure first, then decode: only a literal ',' separates values, so
    // `Name=a%2Cb+c` is ONE value `a,b+c` (a decoded comma never re-splits).
    for (const raw of token.slice(eq + 1).split(',')) {
      if (raw.length === 0) continue;
      (out[key] ??= []).push(percentDecode(raw));
    }
  }
  return out;
}

function splitSeqRegion(line: string, lineNo: number, diagnostics: Diagnostic[]): void {
  // ##sequence-region seqid start end
  const m = /^##sequence-region\s+(\S+)\s+(\d+)\s+(\d+)\s*$/.exec(line.trim());
  if (!m) return;
  const seqid = m[1]!;
  const start = Number(m[2]);
  const end = Number(m[3]);
  if (start !== 1) {
    diagnostics.push(
      warning('GFF3_NONZERO_REGION', `##sequence-region for '${seqid}' starts at ${start} (only 1-based is supported)`, { line: lineNo }),
    );
  }
  regionLength.set(seqid, end);
  regionOrder.push(seqid);
}

/** global (per-call) state for sequence regions — recreated per parseGff3 call */
let regionLength = new Map<string, number>();
let regionOrder: string[] = [];

function buildFeature(
  seqid: string,
  type: string,
  lines: RawFeatureLine[],
  lengthBp: number,
  topology: Topology,
  sourceFileId: string,
  diagnostics: Diagnostic[],
): Feature | null {
  const id = lines[0]!.id ?? `${seqid}:gff:${counter++}`;
  const children: LocationNode[] = [];
  const sourceParts: Feature['sourceParts'] = [];
  const displayParts: FeaturePart[] = [];

  // GFF3 rows are unordered. Preserve sourceLine provenance, but make the
  // location tree and biological reading order independent of file order.
  for (const ln of [...lines].sort((a, b) => a.start - b.start || a.end - b.end)) {
    // validate coordinates
    if (!Number.isSafeInteger(ln.start) || !Number.isSafeInteger(ln.end) || ln.start < 1 || ln.start > ln.end) {
      diagnostics.push(error('GFF3_INVALID_COORDINATES', `feature '${id}' line ${ln.line} has invalid coordinates ${ln.start}..${ln.end}`, { sourceFileId, featureId: id, line: ln.line }));
      return null;
    }
    const span = ln.end - ln.start + 1;
    const segs = geometry(ln.start, ln.end, lengthBp, topology, id, ln.line, diagnostics);
    if (segs === null) return null;
    const partId = `${id}:part:${sourceParts.length}`;
    for (const seg of segs) {
      displayParts.push({
        sourcePartId: partId,
        start: seg.start,
        end: seg.end,
        strand: strandOf(ln.strand),
        phase: null, // phase lives in sourcePart; mirrored in single segment below
        partialStart: false,
        partialEnd: false,
      });
    }
    sourceParts.push({
      id: partId,
      partIndices: segs.map((_, k) => displayParts.length - segs.length + k),
      phase: phaseOf(type, ln.phase, ln.line, id, diagnostics),
      sourceFileId,
      sourceLine: ln.line,
    });
    for (const seg of segs) children.push({ kind: 'range', start: seg.start, end: seg.end, startFuzz: 'exact', endFuzz: 'exact' });
  }

  // mirrors phase into a single-segment FeaturePart (phase stays null when the
  // source line wrapped into two display segments; sourcePart remains the only
  // phase holder)
  if (displayParts.length === 1) {
    const sp = sourceParts[0]!;
    if (sp.phase !== null) displayParts[0]!.phase = sp.phase;
  }

  const strand = strandOf(lines[0]!.strand);
  const forward: LocationNode = children.length === 1 ? children[0]! : { kind: 'join', children };
  const location: LocationNode = strand === '-' ? { kind: 'complement', child: forward } : forward;
  const parentIds = [...new Set(lines.flatMap((l) => l.parents))];
  const feature: Feature = {
    id,
    recordId: seqid,
    type,
    label: lines[0]!.attrs['Name']?.[0] ?? id,
    parentIds,
    location,
    rawLocation: null,
    parts: displayParts,
    sourceParts,
    // GFF3 lists parts in file order; a minus-strand feature is read 5'→3' from
    // the highest coordinate, so its biological order is the reverse.
    biologicalPartOrder:
      strandOf(lines[0]!.strand) === '-' ? displayParts.map((_, i) => displayParts.length - 1 - i) : displayParts.map((_, i) => i),
    strand,
    qualifiers: mergeAttrs(lines),
    evidence: 'imported',
    sourceFileIds: [sourceFileId],
    extractionStatus: 'exact',
    diagnosticCodes: [],
  };
  return feature;
}

let counter = 0;

function mergeAttrs(lines: RawFeatureLine[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const ln of lines) {
    for (const [k, vs] of Object.entries(ln.attrs)) (out[k] ??= []).push(...vs);
  }
  return out;
}

function geometry(
  start: number,
  end: number,
  lengthBp: number,
  topology: Topology,
  id: string,
  line: number,
  diagnostics: Diagnostic[],
): { start: number; end: number }[] | null {
  if (end > lengthBp) {
    if (topology === 'circular' && end - start + 1 <= lengthBp && start >= 1) {
      const iv = externalToInternal(start, end);
      return windowIntervals(iv.start, iv.end - iv.start, lengthBp, 'circular');
    }
    diagnostics.push(
      error('GFF3_OUT_OF_BOUNDS', `feature '${id}' line ${line} interval ${start}..${end} exceeds record length ${lengthBp} for topology '${topology}'`, { line }),
    );
    return null;
  }
  const iv = externalToInternal(start, end);
  return [{ start: iv.start, end: iv.end }];
}

function strandOf(s: string): Strand {
  if (s === '+') return '+';
  if (s === '-') return '-';
  return '.';
}

function phaseOf(type: string, phase: string, line: number, id: string, diagnostics: Diagnostic[]): 0 | 1 | 2 | null {
  if (type === 'CDS') {
    if (phase === '0') return 0;
    if (phase === '1') return 1;
    if (phase === '2') return 2;
    diagnostics.push(error('GFF3_INVALID_PHASE', `CDS feature '${id}' line ${line} has invalid/absent phase '${phase}'`, { line }));
    return null;
  }
  // non-CDS: '.' (or anything) → null; never coerced to a CDS phase
  return null;
}

export function parseGff3(
  text: string,
  sourceFileId: string,
  options?: Gff3Options,
): { records: Gff3Record[]; diagnostics: Diagnostic[] } {
  regionLength = new Map();
  regionOrder = [];
  counter = 1;
  const diagnostics: Diagnostic[] = [];
  const topologies = options?.topologies ?? {};
  const sequences = options?.sequences ?? {};

  // strip BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const featureLines: RawFeatureLine[] = [];
  const fastaBlocks = new Map<string, string>();
  let inFasta = false;
  let currentFastaSeqid: string | null = null;
  const fastaSeq: string[] = [];

  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const lineno = i + 1;
    const trimmed = raw.trim();
    if (inFasta) {
      if (trimmed.startsWith('>')) {
        if (currentFastaSeqid) fastaBlocks.set(currentFastaSeqid, fastaSeq.join(''));
        currentFastaSeqid = trimmed.slice(1).split(/\s+/)[0]!;
        fastaSeq.length = 0;
        continue;
      }
      if (trimmed.length > 0) fastaSeq.push(trimmed.replace(/\s+/g, '').toUpperCase());
      continue;
    }
    if (trimmed.startsWith('##FASTA')) { inFasta = true; continue; }
    if (trimmed.startsWith('###')) continue;
    if (trimmed.startsWith('##sequence-region')) { splitSeqRegion(raw, lineno, diagnostics); continue; }
    if (trimmed.startsWith('#')) continue;
    if (trimmed.length === 0) continue;

    const cols = raw.split('\t');
    if (cols.length < 9) {
      diagnostics.push(error('GFF3_NOT_TAB', `line ${lineno} is not tab-separated into 9 columns`, { line: lineno }));
      continue;
    }
    const [seqid, source, type, sStart, sEnd, score, strand, phase, attrs] = cols;
    const start = Number(sStart);
    const end = Number(sEnd);
    const attrsMap = parseAttributes(attrs ?? '');
    const id = attrsMap['ID']?.[0] ?? null;
    const parents = attrsMap['Parent'] ?? [];
    featureLines.push({
      line: lineno,
      seqid: seqid!,
      source: source!,
      type: type!,
      start,
      end,
      score: score ?? '.',
      strand: strand ?? '.',
      phase: phase ?? '.',
      id,
      parents,
      attrs: attrsMap,
    });
  }

  if (fastaSeq.length > 0 && currentFastaSeqid) fastaBlocks.set(currentFastaSeqid, fastaSeq.join(''));

  // group features by id; collect id-set for parent checks
  const byId = new Map<string, RawFeatureLine[]>();
  const idSet = new Set<string>();
  for (const fl of featureLines) {
    const gid = fl.id ?? `${fl.seqid}:gff:${(byId.size + 1)}`;
    (byId.get(gid) ?? byId.set(gid, []).get(gid)!).push(fl);
    if (fl.id) idSet.add(fl.id);
  }

  // conflicting-attribute detection: same id but differing seqid/type
  for (const [gid, group] of byId) {
    const seqids = new Set(group.map((g) => g.seqid));
    const types = new Set(group.map((g) => g.type));
    const strands = new Set(group.map((g) => g.strand));
    if (seqids.size > 1 || types.size > 1 || strands.size > 1) {
      diagnostics.push(error('GFF3_CONFLICTING_FEATURE', `id '${gid}' is shared by different seqid/type/strand`, {}));
    }
  }

  // Parent graph: every Parent of every line counts (a feature may have several).
  const parentsOf = (gid: string): string[] => {
    const g = byId.get(gid);
    if (!g) return [];
    return [...new Set(g.flatMap((line) => line.parents))];
  };
  const parentEdges = new Map<string, string[]>();
  for (const gid of byId.keys()) {
    const ps = parentsOf(gid);
    parentEdges.set(gid, ps);
    for (const p of ps) {
      if (!byId.has(p)) {
        diagnostics.push(error('GFF3_ORPHAN_PARENT', `feature '${gid}' references unknown Parent '${p}'`, {}));
      }
    }
  }
  // Cycle detection over the whole multi-parent graph (any path back to the start).
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (gid: string): void => {
    const seen = state.get(gid);
    if (seen === 2) return;
    if (seen === 1) {
      diagnostics.push(error('GFF3_PARENT_CYCLE', `parent cycle detected: ${[...stack, gid].join(' -> ')}`, {}));
      return;
    }
    state.set(gid, 1);
    stack.push(gid);
    for (const p of parentEdges.get(gid) ?? []) {
      if (byId.has(p)) visit(p);
    }
    stack.pop();
    state.set(gid, 2);
  };
  for (const gid of byId.keys()) visit(gid);

  // build records per seqid (only those appearing in ##sequence-region or features)
  const seqids = new Set<string>([...regionOrder, ...featureLines.map((f) => f.seqid)]);
  const records: Gff3Record[] = [];

  for (const seqid of seqids) {
    const regionLen = regionLength.get(seqid);
    const n = regionLen ?? (sequences[seqid]?.length ?? regionLengthMax(featureLines, seqid));
    if (n === undefined || n <= 0) {
      diagnostics.push(error('GFF3_NO_SEQUENCE_REGION', `seqid '${seqid}' has no ##sequence-region and no usable length`, { recordId: seqid }));
      continue;
    }
    const topology = topologies[seqid] ?? 'unknown';
    const seq = sequences[seqid] ?? fastaBlocks.get(seqid) ?? '';
    if (seq.length > 0 && n > 0 && seq.length !== n) {
      diagnostics.push(
        error('GFF3_LENGTH_MISMATCH', `seqid '${seqid}' sequence length ${seq.length} != declared ${n}`, { recordId: seqid }),
      );
    }
    const features: Feature[] = [];
    for (const gid of byId.keys()) {
      const group = byId.get(gid)!;
      if (group[0]!.seqid !== seqid) continue;
      const f = buildFeature(seqid, group[0]!.type, group, n, topology, sourceFileId, diagnostics);
      if (f) features.push(f);
    }
    records.push({
      seqid,
      sequence: seq,
      lengthBp: n,
      topology,
      strandedness: 'unknown',
      features,
      rawMetadata: {},
      sourceLines: 0,
    });
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    throw new ImportError(diagnostics);
  }
  return { records, diagnostics };
}

function regionLengthMax(lines: RawFeatureLine[], seqid: string): number | undefined {
  let m = 0;
  for (const f of lines) if (f.seqid === seqid && f.end > m) m = f.end;
  return m > 0 ? m : undefined;
}
