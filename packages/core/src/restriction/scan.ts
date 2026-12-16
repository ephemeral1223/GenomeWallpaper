/**
 * Restriction-site scanning (task 03).
 *
 * Per `docs/scientific-contract.md` §6 / C07–C11:
 *   - 4-bit IUPAC subset matching: definite iff every reference symbol is a
 *     subset of the motif symbol (with a non-empty intersection); otherwise a
 *     non-empty intersection is `possible`; an empty intersection is no hit.
 *   - Search the forward motif and its reverse complement (a palindrome is
 *     searched once). Overlapping hits are allowed.
 *   - linear/unknown scans starts `0..N-m`; circular scans every start `0..N-1`
 *     exactly once (wrapping at most `m-1` bases). If `m>N` we return no hits
 *     (short sequence, never loop multiple turns).
 *   - Forward cut: `s+t, s+b`. Reverse cut on the reference top/bottom:
 *     `s+(m-b)`, `s+(m-t)` (roles must be swapped, not just reflected).
 *   - circular: both boundaries mod N. linear/unknown: boundaries outside
 *     `[0,N]` keep the raw integers and set `outOfBounds=true`.
 */
import type { RestrictionEnzyme, RestrictionHit, Topology } from '../types.ts';
import { IUPAC_MASK, reverseComplement } from '../alphabet.ts';

export interface ScanOptions {
  recordId: string;
  topology: Topology;
}

function masksOf(symbol: string): number[] {
  return [...symbol.toUpperCase()].map((ch) => IUPAC_MASK[ch] ?? 0);
}

function maskOfChar(ch: string): number {
  return IUPAC_MASK[ch.toUpperCase()] ?? 0;
}


export function scanEnzyme(
  enzyme: RestrictionEnzyme,
  reference: string,
  options: ScanOptions,
): RestrictionHit[] {
  const N = reference.length;
  const m = enzyme.recognitionIupac.length;
  const hits: RestrictionHit[] = [];

  // short sequence: never loop multiple turns to assemble the motif
  if (m > N || N === 0) return hits;

  const motifMasks = masksOf(enzyme.recognitionIupac);
  const rc = reverseComplement(enzyme.recognitionIupac);
  const isPalindrome = rc === enzyme.recognitionIupac;
  const rcMasks = isPalindrome ? motifMasks : masksOf(rc);

  const top = (s: number, side: 'f' | 'r'): number => {
    const t = enzyme.topCutOffset;
    const b = enzyme.bottomCutOffset;
    if (side === 'f') return s + t;
    return s + (m - b);
  };
  const bottom = (s: number, side: 'f' | 'r'): number => {
    const t = enzyme.topCutOffset;
    const b = enzyme.bottomCutOffset;
    if (side === 'f') return s + b;
    return s + (m - t);
  };

  const circular = options.topology === 'circular';
  const maxStart = circular ? N : N - m + 1;

  const charAt = (s: number, i: number): string =>
    circular ? reference[(s + i) % N]! : reference[s + i]!;

  const matchAt = (s: number, masks: number[]): boolean => {
    for (let i = 0; i < m; i++) {
      const r = maskOfChar(charAt(s, i));
      if ((r & masks[i]!) === 0) return false;
    }
    return true;
  };

  const classifyAt = (s: number, masks: number[]): 'definite' | 'possible' | null => {
    let definite = true;
    for (let i = 0; i < m; i++) {
      const r = maskOfChar(charAt(s, i));
      const mm = masks[i]!;
      if ((r & mm) === 0) return null;
      if ((r & ~mm) !== 0) definite = false;
    }
    return definite ? 'definite' : 'possible';
  };

  const seen = new Set<string>();

  function push(s: number, orientation: '+' | '-', masks: number[], side: 'f' | 'r'): void {
    const cert = classifyAt(s, masks);
    if (cert === null) return;
    let tb = top(s, side);
    let bb = bottom(s, side);
    let outOfBounds = false;
    if (circular) {
      tb = ((tb % N) + N) % N;
      bb = ((bb % N) + N) % N;
    } else {
      if (tb < 0 || tb > N || bb < 0 || bb > N) outOfBounds = true;
    }
    // palindrome de-dup
    const key = orientation === '+' ? `f:${s}` : `r:${s}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({
      id: `${enzyme.id}:${s}:${orientation}`,
      recordId: options.recordId,
      enzymeId: enzyme.id,
      recognitionStart: s,
      recognitionLengthBp: m,
      orientation,
      certainty: cert === 'definite' ? 'definite' : 'possible',
      topCutBoundary: tb,
      bottomCutBoundary: bb,
      outOfBounds,
    });
  }

  for (let s = 0; s < maxStart; s++) {
    push(s, '+', motifMasks, 'f');
    if (!isPalindrome) push(s, '-', rcMasks, 'r');
  }

  return hits;
}

export function scanCatalog(
  enzymes: RestrictionEnzyme[],
  reference: string,
  options: ScanOptions,
): RestrictionHit[] {
  const out: RestrictionHit[] = [];
  for (const e of enzymes) out.push(...scanEnzyme(e, reference, options));
  return out;
}

export type { RestrictionHit };
