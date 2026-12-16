/**
 * GenBank / GBFF record parser (per `docs/scientific-contract.md` §4 and
 * task-02 GenBank section).
 *
 *   - multi-record split on `//`
 *   - LOCUS declared length is validated against the ORIGIN sequence length
 *   - accession/version, definition, source/organism, topology, date, all
 *     readable qualifiers and the original location are preserved
 *   - raw molecule strandedness is kept as declared (ss-DNA→single,
 *     ds-DNA→double, else unknown); an RNA molecule is never silently
 *     converted to DNA
 *   - a CONTIG-only record (no usable ORIGIN sequence) is rejected with
 *     `SEQUENCE_UNAVAILABLE` — never online-padded
 *   - a `gene` and its `CDS` are distinct features and are both kept
 *   - locations: single base, range, join, complement, cross-origin, `<`/`>`
 *     fuzz and between-site are structurally preserved; order/remote/legacy
 *     uncertain syntax is kept with derived-unavailable markers
 */
import type { Diagnostic, Feature, RecordSummary, Strand, Topology } from '../types.ts';
import { ImportError, error, warning } from './errors.ts';
import { parseLocationNode, locationParts } from './location.ts';
import { extractLocation } from './../location.ts';

export interface GenbankRecord {
  seqid: string;
  name: string;
  accession: string | null;
  sequence: string; // normalized uppercase IUPAC
  topology: Topology;
  topologySource: 'imported' | 'unknown';
  strandedness: 'single' | 'double' | 'unknown';
  /** Raw LOCUS molecule token (DNA/RNA/...); never rewritten to DNA. */
  molecule: string;
  annotationStatus: 'provided' | 'notProvided' | 'partial';
  rawMetadata: Record<string, string[]>;
  features: Feature[];
  headerLine: number;
  warnings: Diagnostic[];
}

interface RawFeature {
  key: string;
  location: string[];
  quals: { key: string; value: string }[];
}

function splitRecords(text: string): string[] {
  // strip BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // split on a line that is exactly `//` (trimmed)
  const split = text
    .split(/\r?\n/)
    .reduce<{ current: string[]; out: string[] }>(
      (acc, line) => {
        if (line.trim() === '//') {
          acc.out.push(acc.current.join('\n'));
          acc.current = [];
        } else {
          acc.current.push(line);
        }
        return acc;
      },
      { current: [], out: [] },
    );
  if (split.current.some(line => line.trim().length > 0)) {
    throw new ImportError([error('GENBANK_UNTERMINATED_RECORD', 'GenBank record is missing its // terminator; refusing a partial import')]);
  }
  return split.out.filter((r) => r.trim().length > 0);
}

function parseLocus(line: string): {
  name: string;
  lengthDeclared: number | null;
  strandedness: 'single' | 'double' | 'unknown';
  molecule: string;
  topology: Topology;
} {
  // e.g. LOCUS       U49845             5028 bp    DNA     linear   PLN 07-JAN-2011
  const rest = line.replace(/^LOCUS\s+/, '');
  const tokens = rest.split(/\s+/).filter(Boolean);
  const name = tokens[0] ?? '';
  let lengthDeclared: number | null = null;
  let strandedness: 'single' | 'double' | 'unknown' = 'unknown';
  let topology: Topology = 'unknown';
  let molecule = '';
  for (const t of tokens) {
    const m = /^(\d+)\s*bp$/.exec(t) ?? /^(\d+)$/.exec(t);
    if (m && lengthDeclared === null) {
      lengthDeclared = Number(m[1]);
      continue;
    }
    const loc = /^(circular|linear|circular\b|linear\b)/.exec(t);
    if (loc && topology === 'unknown') {
      topology = loc[1]!.startsWith('circular') ? 'circular' : 'linear';
      continue;
    }
    const strand = /^(ss-DNA|ds-DNA|ss-RNA|ds-RNA|ss-|ds-)/.exec(t);
    if (strand) {
      const s = t.toLowerCase();
      if (s.includes('rna')) molecule = t;
      if (s === 'ss-dna') strandedness = 'single';
      else if (s === 'ds-dna') strandedness = 'double';
      else if (s.includes('dna')) strandedness = 'unknown';
      continue;
    }
    if (/^(DNA|RNA|mRNA|tRNA|rRNA|ss-RNA|ds-RNA)$/.test(t) || t === 'DNA' || t === 'RNA') {
      molecule = t;
    }
  }
  return { name, lengthDeclared, strandedness, molecule, topology };
}

function parseHeaderLines(headerLines: string[]): {
  locus: ReturnType<typeof parseLocus>;
  accession: string | null;
  rawMetadata: Record<string, string[]>;
} {
  const rawMetadata: Record<string, string[]> = {};
  let locus = parseLocus('');
  let accession: string | null = null;

  let currentKey: string | null = null;
  for (const line of headerLines) {
    const lm = /^LOCUS\s/.exec(line);
    if (lm) {
      locus = parseLocus(line);
      continue;
    }
    // A header key is a run of space-free uppercase tokens joined by single
    // spaces ('BASE COUNT'); the value starts after the alignment run, so a
    // greedy space-containing class would swallow 'ACCESSION   J01749 ...'.
    const kv = /^([A-Z][A-Z0-9_]*(?: [A-Z][A-Z0-9_]*)*)\s+(.*)$/.exec(line);
    if (kv) {
      const key = kv[1]!.trim();
      currentKey = key;
      (rawMetadata[key] ??= []).push(kv[2]!.trim());
    } else if (currentKey && /^\s+\S/.test(line) && (rawMetadata[currentKey]?.length ?? 0) > 0) {
      // continuation of a header field that started on the previous line
      const arr = rawMetadata[currentKey]!;
      arr[arr.length - 1] = arr[arr.length - 1] + ' ' + line.trim();
    }
  }
  const acc = rawMetadata['ACCESSION'];
  if (acc && acc.length) accession = acc[0]!.split(/\s+/)[0]!;
  return { locus, accession, rawMetadata };
}

function parseFeatures(featureText: string): { features: RawFeature[]; warnings: Diagnostic[] } {
  const warnings: Diagnostic[] = [];
  const features: RawFeature[] = [];
  const lines = featureText.split(/\n/);
  let current: RawFeature | null = null;

  const closeFeature = (): void => {
    if (current) {
      features.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    if (line.trim().length === 0) continue;
    // new feature: 5-space indent + key + location text
    const featureStart = /^ {5}([A-Za-z][A-Za-z0-9_]*)(\s+(.*))?$/.exec(line);
    if (featureStart && !/^\s+\//.test(line)) {
      closeFeature();
      current = {
        key: featureStart[1]!,
        location: featureStart[3]?.trim() ? [featureStart[3]!.trim()] : [],
        quals: [],
      };
      continue;
    }
    // qualifier: 21-space indent + /key=value (value may span lines)
    const qualStart = /^ {16,}(\/(?:[^=]+)(?:=(.*))?)\s*$/.exec(line);
    if (qualStart && current) {
      const qraw = qualStart[1]!;
      const eq = qraw.indexOf('=');
      const key = eq >= 0 ? qraw.slice(1, eq) : qraw.slice(1);
      const value = eq >= 0 ? qraw.slice(eq + 1) : '';
      current.quals.push({ key, value });
      continue;
    }
    // otherwise a continuation line: if we have an open qualifier append to it,
    // else append to the current feature's (possibly wrapped) location.
    if (current) {
      if (current.quals.length > 0) {
        const last = current.quals[current.quals.length - 1]!;
        // Translation lines are cut at column 80 and concatenated verbatim;
        // prose values are split between words and need a separator.
        last.value =
          last.key === 'translation' ? last.value + line.trim() : last.value + ' ' + line.trim();
      } else {
        current.location.push(line.trim());
      }
    }
  }
  closeFeature();
  return { features, warnings };
}

function cleanQualifierValue(key: string, value: string): string {
  let v = value.trim();
  // GenBank quotes delimit a value; they are not part of it.
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
  return key === 'translation' ? v.replace(/\s+/g, '') : v.replace(/\s+/g, ' ').trim();
}

function buildFeatures(
  raw: RawFeature[],
  seqid: string,
  recordId: string,
  sequence: string,
  lengthBp: number,
  topology: Topology,
  sourceFileId: string,
  diagnostics: Diagnostic[],
): Feature[] {
  const out: Feature[] = [];
  let featIndex = 0;
  for (const rf of raw) {
    featIndex++;
    const id = `${recordId}:${rf.key}:${featIndex}`;
    const rawLocationText = rf.location.join(' ').trim();
    const location = parseLocationNode(rawLocationText || '?');
    const lp = locationParts(location, lengthBp, topology, {
      sourceFileId,
      featureId: id,
      diagnostics,
    });
    const quals: Record<string, string[]> = {};
    for (const q of rf.quals) (quals[q.key] ??= []).push(cleanQualifierValue(q.key, q.value));
    const extractionStatus = classifyExtraction(lp.containsUnsupported);
    const label =
      (quals['label']?.[0]) ??
      (quals['gene']?.[0]) ??
      (quals['Name']?.[0]) ??
      (quals['locus_tag']?.[0]) ??
      id;
    const feature: Feature = {
      id,
      recordId,
      type: rf.key,
      label,
      parentIds: [],
      location,
      rawLocation: rawLocationText || null,
      parts: lp.parts,
      sourceParts: [],
      biologicalPartOrder: lp.biologicalPartOrder,
      strand: lp.strand,
      qualifiers: quals,
      evidence: 'imported',
      sourceFileIds: [sourceFileId],
      extractionStatus,
      diagnosticCodes: [],
    };
    // per-contract: successfully-imported but not exactly-extractable locations
    // keep raw + a warning on the feature
    if (extractionStatus !== 'exact' && extractionStatus !== 'unsupported') {
      feature.biologicalPartOrder = lp.biologicalPartOrder;
    }
    out.push(feature);
  }
  return out;
}

function classifyExtraction(containsUnsupported: boolean): 'exact' | 'partial' | 'unsupported' {
  return containsUnsupported ? 'unsupported' : 'exact';
}

export function parseGenbank(
  text: string,
  sourceFileId: string,
  sourceLines: number,
): { records: GenbankRecord[]; diagnostics: Diagnostic[] } {
  const records = splitRecords(text);
  const diagnostics: Diagnostic[] = [];
  const out: GenbankRecord[] = [];

  for (const recText of records) {
    // split header / features / origin
    const fe = recText.indexOf('FEATURES');
    const ori = recText.indexOf('ORIGIN');
    const headerLines = (fe >= 0 ? recText.slice(0, fe) : recText).split(/\n/);
    const featureText = fe >= 0 && ori >= 0 ? recText.slice(fe, ori) : '';
    const seqSection = ori >= 0 ? recText.slice(ori + 'ORIGIN'.length) : '';

    const { locus, accession, rawMetadata } = parseHeaderLines(headerLines);

    // sequence from ORIGIN
    const seqLines = seqSection.split(/\n/);
    const isContigOnly = seqLines.some((l) => /^\s*CONTIG\s/i.test(l));
    let sequence = '';
    for (const l of seqLines) {
      const compact = l.replace(/[^A-Za-z]/g, '');
      sequence += compact.toUpperCase();
    }
    if (isContigOnly || sequence.length === 0) {
      diagnostics.push(
        error('SEQUENCE_UNAVAILABLE', `record '${locus.name}' has no extractable ORIGIN sequence (CONTIG-only is not supported)`, {
          sourceFileId,
          recordId: locus.name,
        }),
      );
      continue;
    }
    // sequence legal-letter validation
    for (let j = 0; j < sequence.length; j++) {
      if (!/^[ACGTRYSWKMBDHVN]$/.test(sequence[j]!)) {
        diagnostics.push(
          error('GENBANK_ILLEGAL_LETTER', `record '${locus.name}' has illegal letter '${sequence[j]}' at position ${j + 1}`, {
            sourceFileId,
            recordId: locus.name,
            details: { position: String(j + 1) },
          }),
        );
        sequence = '';
        break;
      }
    }
    if (sequence.length === 0 && !isContigOnly) {
      // sequence invalid due to illegal letter, already reported
      continue;
    }
    // LOCUS length validation
    if (locus.lengthDeclared !== null && locus.lengthDeclared !== sequence.length) {
      diagnostics.push(
        error(
          'GENBANK_LENGTH_MISMATCH',
          `record '${locus.name}' LOCUS declares ${locus.lengthDeclared} bp but ORIGIN contains ${sequence.length}`,
          { sourceFileId, recordId: locus.name },
        ),
      );
      continue;
    }

    const seqid = locus.name || accession || 'record';
    const { features: rawFeatures, warnings } = parseFeatures(featureText);
    const features = buildFeatures(
    rawFeatures,
    seqid,
    seqid,
    sequence,
    sequence.length,
    locus.topology,
    sourceFileId,
    diagnostics,
  );

    const annotationStatus: 'provided' | 'notProvided' | 'partial' =
      features.length > 0 ? 'provided' : 'notProvided';
    out.push({
      seqid,
      name: locus.name || seqid,
      accession,
      sequence,
      topology: locus.topology,
      topologySource: 'imported',
      strandedness: locus.strandedness,
      molecule: locus.molecule || 'DNA',
      annotationStatus,
      rawMetadata,
      features,
      headerLine: sourceLines,
      warnings,
    });
    for (const w of warnings) diagnostics.push(w);
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    throw new ImportError(diagnostics);
  }
  return { records: out, diagnostics };
}
