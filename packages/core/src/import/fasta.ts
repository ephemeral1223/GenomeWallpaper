/**
 * FASTA parser (per `docs/scientific-contract.md` §4 and task-02 FASTA section).
 *
 *   - multi-record; BOM / LF / CRLF / line wrapping / ASCII layout whitespace /
 *     mixed case all supported
 *   - seqid = the first token of a header line; the description is the rest
 *   - header and description text are preserved verbatim (raw text, not parsed
 *     into gene/plasmid/circular facts)
 *   - topology and strandedness default to `unknown`
 *   - fatal: duplicate seqid, empty sequence, sequence without a header,
 *     illegal (non-IUPAC-DNA) letter — each produces a stable diagnostic; the
 *     record is never renamed with a counter nor dropped silently, and a fatal
 *     error fails the whole import (no partial dataset).
 */
import type { Diagnostic } from '../types.ts';
import { ImportError, error } from './errors.ts';

export interface FastaRecord {
  seqid: string;
  description: string;
  headerRaw: string;
  /** Normalized uppercase validated IUPAC DNA. */
  sequence: string;
  /** 1-based line number of the header. */
  headerLine: number;
}

export interface FastaParseResult {
  records: FastaRecord[];
  diagnostics: Diagnostic[];
}

const VALID_LETTER_RE = /^[ACGTRYSWKMBDHVN]$/;

export function parseFasta(text: string, sourceFileId: string): FastaParseResult {
  // strip UTF-8 BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const diagnostics: Diagnostic[] = [];
  const records: FastaRecord[] = [];

  const lines = text.split(/\r?\n/);
  let current: FastaRecord | null = null;
  const seenSeqids = new Set<string>();

  const finishCurrent = (): void => {
    if (current === null) return;
    const seq = current.sequence;
    if (seq.length === 0) {
      diagnostics.push(
        error('FASTA_EMPTY_SEQUENCE', `record '${current.seqid}' has an empty sequence`, {
          sourceFileId,
          line: current.headerLine,
          recordId: current.seqid,
        }),
      );
    } else {
      records.push(current);
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.length === 0) continue;
    if (raw[0] === '>') {
      finishCurrent();
      const headerBody = raw.slice(1).trim();
      const parts = headerBody.split(/\s+/);
      const seqid = parts[0] ?? '';
      const description = headerBody.slice(seqid.length).trim();
      if (seqid.length === 0) {
        diagnostics.push(
          error('FASTA_EMPTY_HEADER', 'sequence has a header with no seqid', {
            sourceFileId,
            line: i + 1,
          }),
        );
        current = null;
      } else {
        if (seenSeqids.has(seqid)) {
          diagnostics.push(
            error('FASTA_DUPLICATE_SEQID', `duplicate seqid '${seqid}'`, {
              sourceFileId,
              line: i + 1,
              recordId: seqid,
            }),
          );
        }
        seenSeqids.add(seqid);
        current = { seqid, description, headerRaw: raw, sequence: '', headerLine: i + 1 };
      }
      continue;
    }
    if (current === null) {
      diagnostics.push(
        error('FASTA_HEADERLESS_SEQUENCE', `sequence data appears before any header (line ${i + 1})`, {
          sourceFileId,
          line: i + 1,
        }),
      );
      continue;
    }
    // strip ASCII layout whitespace; keep letters; normalize to uppercase
    const compact = raw.replace(/[\s]/g, '');
    current.sequence += compact.toUpperCase();
  }
  finishCurrent();

  for (const rec of records) {
    for (let j = 0; j < rec.sequence.length; j++) {
      const ch = rec.sequence[j]!;
      if (!VALID_LETTER_RE.test(ch)) {
        diagnostics.push(
          error(
            'FASTA_ILLEGAL_LETTER',
            `record '${rec.seqid}' has illegal letter '${ch}' at sequence position ${j + 1}`,
            { sourceFileId, line: rec.headerLine, recordId: rec.seqid, details: { position: String(j + 1) } },
          ),
        );
        break;
      }
    }
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    throw new ImportError(diagnostics);
  }
  return { records, diagnostics };
}
