/**
 * Import orchestrator (per `docs/tasks/02-input-parsers.md`).
 *
 * A single transactional entry point: detection -> decode -> per-adapter parse
 * -> cumulative-limit enforcement -> manifest/record assembly. It returns
 * `ImportResult`:
 *   - `success`  -> a fully-validated `ParsedDataset` (old data is replaced only
 *                   once a complete success is returned; never a partial set)
 *   - `error`    -> `dataset: null` with the diagnostics that failed the batch
 *   - `cancelled`-> reserved for caller-initiated cancellation (not produced by
 *                   these synchronous adapters)
 *
 * Records are merged by seqid across sources (e.g. FASTA sequence + GFF3
 * annotation of the same reference); limits are enforced cumulatively over the
 * whole transaction and never satisfied by truncating the first N entries.
 */
import { sha256Hex } from '../hash/sha256.ts';
import { isDnaLetter } from '../alphabet.ts';
import type {
  DatasetManifest,
  Diagnostic,
  Feature,
  ImportResult,
  ParsedDataset,
  ParsedRecord,
  RecordSummary,
  SourceFile,
  Topology,
} from '../types.ts';
import { checkLimits } from './limits.ts';
import type { LimitCounts } from './limits.ts';
import { detectFormat } from './detect.ts';
import type { DetectedFormat } from './detect.ts';
import { parseFasta } from './fasta.ts';
import { parseGenbank } from './genbank.ts';
import { parseGff3 } from './gff3.ts';
import type { Gff3Options } from './gff3.ts';
import { ImportError, error } from './errors.ts';

/** Importer version recorded in every manifest. */
export const IMPORTER_VERSION = '0.2.0';

export interface ImportSource {
  sourceFileId: string;
  displayName: string;
  bytes: Uint8Array;
  /** Force a format (skips content sniffing). */
  format?: DetectedFormat;
}

export interface ImportOptions {
  datasetId?: string;
  /** Per-seqid topology for GFF3 (GFF3 carries no topology). */
  topologies?: Record<string, Topology>;
  /** Per-seqid explicit sequence for GFF3 without embedded ##FASTA. */
  sequences?: Record<string, string>;
}

interface InternalRecord {
  seqid: string;
  summary: Omit<RecordSummary, 'sourceFileIds'>;
  sequence: string;
  features: Feature[];
  rawMetadata: Record<string, string[]>;
  annotationStatus: RecordSummary['annotationStatus'];
  strandedness: RecordSummary['strandedness'];
  topology: Topology;
  topologySource: RecordSummary['topologySource'];
  sourceFileIds: string[];
  /** Length declared by an annotation source (never invented for bare FASTA). */
  declaredLengthBp: number;
}

function toInternal(seqid: string): InternalRecord {
  return {
    seqid,
    summary: {
      id: seqid,
      name: seqid,
      accession: null,
      lengthBp: 0,
      molecule: 'DNA',
      topology: 'unknown',
      topologySource: 'unknown',
      strandedness: 'unknown',
      annotationStatus: 'notProvided',
    },
    sequence: '',
    features: [],
    rawMetadata: {},
    annotationStatus: 'notProvided',
    strandedness: 'unknown',
    topology: 'unknown',
    topologySource: 'unknown',
    sourceFileIds: [],
    declaredLengthBp: 0,
  };
}

function decodeText(bytes: Uint8Array): string {
  // detectFormat already guarantees UTF-8 text (or rejects); decode non-fatal.
  return new TextDecoder('utf-8').decode(bytes);
}

function firstIllegalLetter(sequence: string): number | null {
  for (let i = 0; i < sequence.length; i++) {
    if (!isDnaLetter(sequence[i]!)) return i;
  }
  return null;
}

function addLimitDiagnostics(state: LimitCounts): Diagnostic[] {
  return checkLimits(state);
}

export function importSources(sources: ImportSource[], options?: ImportOptions): ImportResult {
  try {
    return importSourcesUnsafe(sources, options);
  } catch (err) {
    if (err instanceof ImportError) {
      return { status: 'error', dataset: null, diagnostics: err.diagnostics };
    }
    throw err;
  }
}

function importSourcesUnsafe(sources: ImportSource[], options?: ImportOptions): ImportResult {
  const diagnostics: Diagnostic[] = [];
  const internal = new Map<string, InternalRecord>();
  const sourceFiles: SourceFile[] = [];
  const limitState: LimitCounts = { rawBytes: 0, totalBp: 0, records: 0, features: 0, sourceParts: 0 };
  const gffOptions: Gff3Options = {
    topologies: options?.topologies,
    sequences: options?.sequences,
  };

  for (const src of sources) {
    limitState.rawBytes += src.bytes.byteLength;
    const det = src.format
      ? { format: src.format, code: undefined as string | undefined, note: undefined as string | undefined }
      : detectFormat(src.bytes, src.displayName);
    const sfFormat: SourceFile['format'] =
      det.format === 'dna' || det.format === 'unsupported'
        ? 'fasta'
        : (det.format as SourceFile['format']);
    sourceFiles.push({
      id: src.sourceFileId,
      displayName: src.displayName,
      format: sfFormat,
      byteLength: src.bytes.byteLength,
      sha256: sha256Hex(src.bytes),
    });

    if (det.format === 'dna' || det.format === 'unsupported') {
      diagnostics.push(
        error(
          det.code ?? 'UNSUPPORTED_FORMAT',
          det.note ?? `format '${det.format}' is not supported`,
          { sourceFileId: src.sourceFileId },
        ),
      );
      continue;
    }
    const text = decodeText(src.bytes);

    let parsedInternals: InternalRecord[] = [];
    if (det.format === 'fasta') {
      const r = parseFasta(text, src.sourceFileId);
      for (const rec of r.records) {
        const int = toInternal(rec.seqid);
        int.sequence = rec.sequence;
        int.summary.lengthBp = rec.sequence.length;
        int.rawMetadata['description'] = [rec.description];
        int.sourceFileIds = [src.sourceFileId];
        parsedInternals.push(int);
      }
      diagnostics.push(...r.diagnostics);
    } else if (det.format === 'genbank') {
      const r = parseGenbank(text, src.sourceFileId, 0);
      for (const rec of r.records) {
        const int = toInternal(rec.seqid);
        int.sequence = rec.sequence;
        int.summary.lengthBp = rec.sequence.length;
        int.summary.accession = rec.accession;
        int.summary.name = rec.name || rec.seqid;
        int.topology = rec.topology;
        int.topologySource = rec.topologySource;
        int.strandedness = rec.strandedness;
        if (rec.molecule.toUpperCase() !== 'DNA') {
          // RecordSummary.molecule is contractually 'DNA'; an RNA record is not
          // representable and must fail the batch rather than be relabelled.
          diagnostics.push(
            error(
              'MOLECULE_NOT_DNA',
              `record '${rec.seqid}' declares molecule '${rec.molecule}'; only DNA records are importable`,
              { sourceFileId: src.sourceFileId, recordId: rec.seqid },
            ),
          );
        }
        int.annotationStatus = rec.annotationStatus;
        int.features = rec.features;
        int.rawMetadata = rec.rawMetadata;
        int.sourceFileIds = [src.sourceFileId];
        parsedInternals.push(int);
      }
      diagnostics.push(...r.diagnostics);
    } else if (det.format === 'gff3') {
      const r = parseGff3(text, src.sourceFileId, gffOptions);
      for (const rec of r.records) {
        const int = toInternal(rec.seqid);
        int.sequence = rec.sequence;
        int.summary.lengthBp = rec.lengthBp;
        int.declaredLengthBp = rec.lengthBp;
        int.topology = rec.topology;
        int.strandedness = rec.strandedness;
        int.features = rec.features;
        int.annotationStatus = rec.features.length > 0 ? 'provided' : 'notProvided';
        int.sourceFileIds = [src.sourceFileId];
        parsedInternals.push(int);
      }
      diagnostics.push(...r.diagnostics);
    }

    // merge by seqid across sources: annotation may join a reference, but a
    // seqid may never be defined twice and no source may be silently preferred.
    for (const pi of parsedInternals) {
      const existing = internal.get(pi.seqid);
      if (!existing) {
        internal.set(pi.seqid, pi);
        continue;
      }
      existing.features.push(...pi.features);
      if (pi.annotationStatus !== 'notProvided') existing.annotationStatus = pi.annotationStatus;
      if (pi.declaredLengthBp > 0 && existing.declaredLengthBp === 0) existing.declaredLengthBp = pi.declaredLengthBp;
      if (pi.sequence.length > 0 && existing.sequence.length > 0) {
        diagnostics.push(
          pi.sequence === existing.sequence
            ? error(
                'IMPORT_DUPLICATE_SEQID',
                `record '${pi.seqid}' is supplied with bases by more than one source file; one reference must have exactly one definition`,
                { sourceFileId: src.sourceFileId, recordId: pi.seqid },
              )
            : error(
                'IMPORT_SEQUENCE_MISMATCH',
                `source files disagree on the bases of '${pi.seqid}'; refusing to choose one definition`,
                { sourceFileId: src.sourceFileId, recordId: pi.seqid },
              ),
        );
      }
      if (pi.sequence.length > 0 && existing.sequence.length === 0) existing.sequence = pi.sequence;
      existing.sourceFileIds.push(...pi.sourceFileIds);
    }
  }

  // build final records + cumulative limits
  const records: ParsedRecord[] = [];
  for (const int of internal.values()) {
    // An explicit topology is a user interpretation: it overrides the imported
    // value for every format and must be attributed, not passed off as imported.
    const topologyOverride = options?.topologies?.[int.seqid];
    if (topologyOverride) {
      int.topology = topologyOverride;
      int.topologySource = 'userOverride';
    }
    const seqLen = int.sequence.length;
    if (seqLen === 0) {
      // Annotation without a reference is not a record: coordinates could not be
      // checked and no base could ever be drawn.
      diagnostics.push(
        error(
          'RECORD_SEQUENCE_UNAVAILABLE',
          `record '${int.seqid}' has no reference sequence; an annotation-only record is not importable (declared length ${int.summary.lengthBp} bp)`,
          { recordId: int.seqid },
        ),
      );
      continue;
    }
    const illegal = firstIllegalLetter(int.sequence);
    if (illegal !== null) {
      diagnostics.push(
        error(
          'IMPORT_ILLEGAL_LETTER',
          `record '${int.seqid}' has illegal sequence letter '${int.sequence[illegal]}' at position ${illegal + 1}`,
          { recordId: int.seqid, details: { position: String(illegal + 1) } },
        ),
      );
    }
    if (int.declaredLengthBp > 0 && int.declaredLengthBp !== seqLen) {
      diagnostics.push(
        error(
          'IMPORT_LENGTH_MISMATCH',
          `record '${int.seqid}' declares ${int.declaredLengthBp} bp but its reference has ${seqLen} bases`,
          { recordId: int.seqid },
        ),
      );
    }
    for (const f of int.features) {
      const bad = f.parts.find(
        (p) =>
          !Number.isSafeInteger(p.start) ||
          !Number.isSafeInteger(p.end) ||
          p.start < 0 ||
          p.start >= p.end ||
          p.end > seqLen,
      );
      if (bad) {
        diagnostics.push(
          error(
            'FEATURE_OUT_OF_RANGE',
            `feature '${f.id}' has part [${bad.start},${bad.end}) outside reference length ${seqLen}`,
            { recordId: int.seqid, featureId: f.id },
          ),
        );
      }
    }
    int.summary.lengthBp = seqLen;
    int.annotationStatus =
      int.features.length > 0 ? (int.annotationStatus === 'partial' ? 'partial' : 'provided') : 'notProvided';
    int.summary.topology = int.topology;
    int.summary.topologySource = int.topologySource;
    int.summary.strandedness = int.strandedness;
    int.summary.annotationStatus = int.annotationStatus;
    const summarySourceFileIds = [...new Set(int.sourceFileIds)];
    limitState.totalBp += int.summary.lengthBp;
    limitState.records += 1;
    limitState.features += int.features.length;
    limitState.sourceParts += int.features.reduce((a, f) => a + f.parts.length, 0);
    const summary: RecordSummary = { ...int.summary, sourceFileIds: summarySourceFileIds };
    const seqBytes = new TextEncoder().encode(int.sequence);
    records.push({
      summary,
      sequence: seqBytes,
      features: int.features,
      rawMetadata: int.rawMetadata,
    });
  }

  const limitErrors = addLimitDiagnostics(limitState);
  if (limitErrors.length > 0) throw new ImportError(limitErrors);

  if (records.length === 0) diagnostics.push(error('IMPORT_NO_RECORDS', 'No usable reference sequence records were found'));

  if (diagnostics.some((d) => d.severity === 'error')) {
    throw new ImportError(diagnostics);
  }

  const hasSequence = records.length > 0 && records.every((r) => r.sequence.byteLength > 0);
  const manifest = buildManifest(sourceFiles, records, diagnostics, hasSequence, options);
  const dataset: ParsedDataset = { manifest, records, diagnostics };
  return { status: 'success', dataset, diagnostics };
}

function buildManifest(
  sourceFiles: SourceFile[],
  records: ParsedRecord[],
  diagnostics: Diagnostic[],
  hasSequence: boolean,
  options?: ImportOptions,
): DatasetManifest {
  const hasFeatures = records.some((r) => r.features.length > 0);
  const infoCount = diagnostics.filter((d) => d.severity === 'info').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  // Content-addressed identity: the same bytes always yield the same
  // revision and different bytes can never share one, so a stale worker
  // result from another import is always rejected (task 04 revision rule).
  // Interpretation options change the dataset as much as the bytes do: the same
  // file read as linear or circular is a different dataset and must never share
  // a revision. Explicit reference sequences are folded in by content.
  const optionsSeed = [
    ...Object.entries(options?.topologies ?? {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([seqid, topology]) => `topology:${seqid}=${topology}`),
    ...Object.entries(options?.sequences ?? {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([seqid, sequence]) => `sequence:${seqid}=${sha256Hex(new TextEncoder().encode(sequence))}`),
  ];
  // The caller may list its sources in any order (a FASTA before or after the
  // annotation that belongs to it); identity must not depend on that order.
  const revisionSeed = [
    ...sourceFiles
      .map((f) => `${f.id}:${f.sha256}`)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ...records.map((r) => `${r.summary.id}:${r.summary.lengthBp}:${r.features.length}`),
    ...optionsSeed,
    `importer:${IMPORTER_VERSION}`,
  ].join('|');
  const datasetRevision = 'rev-' + sha256Hex(new TextEncoder().encode(revisionSeed)).slice(0, 16);
  return {
    schemaVersion: 1,
    datasetId: options?.datasetId ?? `ds-${datasetRevision}`,
    datasetRevision,
    createdAtUtc: new Date().toISOString(),
    title: sourceFiles.map((f) => f.displayName).join(' + ') || 'imported dataset',
    sourceFiles,
    records: records.map((r) => r.summary),
    importerVersion: IMPORTER_VERSION,
    algorithmVersions: {},
    diagnosticSummary: { info: infoCount, warning: warningCount, error: errorCount },
    capabilities: {
      sequence: records.length > 0 && hasSequence,
      features: hasFeatures,
      statisticsTiles: false,
      navigationState: false,
    },
  };
}

export function importFile(
  bytes: Uint8Array,
  filename: string,
  sourceFileId: string,
  options?: ImportOptions,
): ImportResult {
  return importSources([{ sourceFileId, displayName: filename, bytes }], options);
}
