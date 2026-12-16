/**
 * Input format detection. Detection is by *content* first; the file extension
 * only assists. SnapGene `.dna` is never treated as a text FASTA fallback: it
 * is reported as `FORMAT_DEFERRED` with guidance to export GenBank. A binary
 * buffer is never decoded as FASTA.
 */
import { InputError } from '../errors.ts';

export type DetectedFormat = 'fasta' | 'genbank' | 'gff3' | 'dna' | 'unsupported';

export interface Detection {
  format: DetectedFormat;
  /** Stable diagnostic code when detection yields a deferred/unsupported result. */
  code?: string;
  note?: string;
}

/** First non-empty line of a decoded text buffer, or null. */
function firstNonEmptyLine(text: string): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length > 0) return line;
  }
  return null;
}

/** Does the leading buffer look like a SnapGene `.dna` file? */
function isSnapGeneMagic(bytes: Uint8Array): boolean {
  // SnapGene format has no universal public magic, so we rely on the presence
  // of a small binary header heuristic. In practice the `.dna` extension is the
  // primary signal. A buffer with control bytes / NULs at the head is binary.
  if (bytes.length < 4) return false;
  // ASCII-ish first 4 bytes is not SnapGene binary; binary payloads typically
  // contain NUL or high control bytes early.
  const head = bytes.slice(0, 64);
  let control = 0;
  for (const b of head) {
    if (b === 0 || (b < 0x09) || (b > 0x0d && b < 0x20)) control++;
  }
  return control > 8;
}

export function detectFormat(bytes: Uint8Array, filename: string): Detection {
  const ext = filename.toLowerCase().split('.').pop() ?? '';

  // 1) SnapGene path — extension or binary magic, never a FASTA fallback.
  if (ext === 'dna' || isSnapGeneMagic(bytes)) {
    return {
      format: 'dna',
      code: 'FORMAT_DEFERRED',
      note: '原生 SnapGene .dna 将在后续支持；请先从 SnapGene 导出带注释的 GenBank 文件',
    };
  }

  // 2) Must be valid UTF-8 text; a binary buffer never lands in FASTA.
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return {
      format: 'unsupported',
      code: 'UNSUPPORTED_BINARY',
      note: 'input is not valid UTF-8 text; not decoded as a supported format',
    };
  }
  // strip a UTF-8 BOM for inspection (but keep original bytes for hashing)
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const first = firstNonEmptyLine(text);
  if (first === null) {
    return { format: 'unsupported', code: 'EMPTY_INPUT', note: 'input is empty' };
  }

  if (first.startsWith('>')) return { format: 'fasta' };
  if (/^(LOCUS\b|\/\/\s*$|LOCUS\s)/.test(first)) return { format: 'genbank' };
  if (/^##gff-version\b/i.test(first)) return { format: 'gff3' };
  // GFF3 is 9 tab-separated columns; a data line with 8 tabs is unambiguous.
  if ((first.match(/\t/g) ?? []).length >= 8) return { format: 'gff3' };

  return {
    format: 'unsupported',
    code: 'UNSUPPORTED_FORMAT',
    note: `cannot detect a supported sequence format from '${first.slice(0, 40)}'`,
  };
}
