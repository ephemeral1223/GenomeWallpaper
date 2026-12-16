/**
 * Basic sequence statistics (reference strand), mergeable integer counts, fixed
 * k-mer counting and ACGT Shannon entropy.
 *
 * Formulas per `docs/scientific-contract.md` §5.1:
 *   canonical  = A + C + G + T
 *   ambiguous  = total - canonical
 *   GC fraction= (G+C)/canonical            canonical==0 -> unavailable
 *   AT fraction= (A+T)/canonical
 *   GC%        = 100*GC fraction (display only; DTO stores the fraction)
 *   GC skew    = (G-C)/(G+C)                G+C==0 -> unavailable
 *   AT skew    = (A-T)/(A+T)                A+T==0 -> unavailable
 *   per-letter = 100*count/total
 *
 * LOD/tile merging MUST merge integer counts first, then recompute ratios —
 * never average percentages (C16). No NaN/Infinity ever enters a DTO.
 *
 * k-mers: fixed k in {2,3}, step 1, reference strand. linear/unknown count
 * only windows fully inside the record; circular counts each start once and
 * may cross the origin (N>=k); N<k does not loop multiple turns. Windows
 * containing any non-ACGT base are skipped and do NOT contribute to the
 * frequency denominator.
 */

import type { BaseCounts, DerivedNumber, Topology } from './types.ts';
import { InputError } from './errors.ts';

export const REASON_CANONICAL_ZERO = 'CANONICAL_ZERO';
export const REASON_GCPLUSC_ZERO = 'G_PLUS_C_ZERO';
export const REASON_ATPLUST_ZERO = 'A_PLUS_T_ZERO';
export const REASON_EMPTY = 'EMPTY';

const ACGT = new Set(['A', 'C', 'G', 'T']);

function isAcgt(ch: string): boolean {
  return ACGT.has(ch);
}

/** Count integer base counts for an already-uppercase reference sequence. */
export function countBases(reference: string): BaseCounts {
  let a = 0;
  let c = 0;
  let g = 0;
  let t = 0;
  for (let i = 0; i < reference.length; i++) {
    const ch = reference[i];
    if (ch === 'A') a++;
    else if (ch === 'C') c++;
    else if (ch === 'G') g++;
    else if (ch === 'T') t++;
  }
  const lengthBp = reference.length;
  return {
    lengthBp,
    a,
    c,
    g,
    t,
    ambiguous: lengthBp - (a + c + g + t),
  };
}

export function canonicalOf(counts: BaseCounts): number {
  return counts.a + counts.c + counts.g + counts.t;
}

/** Merge integer counts (tile aggregation). Never average proportions. */
export function mergeBaseCounts(counts: BaseCounts[]): BaseCounts {
  let lengthBp = 0;
  let a = 0;
  let c = 0;
  let g = 0;
  let t = 0;
  let ambiguous = 0;
  for (const cts of counts) {
    lengthBp += cts.lengthBp;
    a += cts.a;
    c += cts.c;
    g += cts.g;
    t += cts.t;
    ambiguous += cts.ambiguous;
  }
  return { lengthBp, a, c, g, t, ambiguous };
}

/**
 * GC fraction in [0,1] — the value stored in `WindowStatistics.gcFraction`
 * (scientific contract §6: store 0.5, display 50%; never write 50 into a
 * fraction field).
 */
export function gcFraction(counts: BaseCounts): DerivedNumber {
  const canon = canonicalOf(counts);
  if (canon === 0) {
    return { value: null, reasonCode: REASON_CANONICAL_ZERO };
  }
  return { value: (counts.g + counts.c) / canon, reasonCode: null };
}

/** GC percent for display, derived from the fraction so the two cannot diverge. */
export function gcPercent(counts: BaseCounts): DerivedNumber {
  const fraction = gcFraction(counts);
  return fraction.value === null ? fraction : { value: fraction.value * 100, reasonCode: null };
}

export function atFraction(counts: BaseCounts): DerivedNumber {
  const canon = canonicalOf(counts);
  if (canon === 0) {
    return { value: null, reasonCode: REASON_CANONICAL_ZERO };
  }
  return { value: (counts.a + counts.t) / canon, reasonCode: null };
}

/** AT percent for display, derived from the fraction. */
export function atPercent(counts: BaseCounts): DerivedNumber {
  const fraction = atFraction(counts);
  return fraction.value === null ? fraction : { value: fraction.value * 100, reasonCode: null };
}

export function gcSkew(counts: BaseCounts): DerivedNumber {
  const gp = counts.g + counts.c;
  if (gp === 0) {
    return { value: null, reasonCode: REASON_GCPLUSC_ZERO };
  }
  return { value: (counts.g - counts.c) / gp, reasonCode: null };
}

export function atSkew(counts: BaseCounts): DerivedNumber {
  const ap = counts.a + counts.t;
  if (ap === 0) {
    return { value: null, reasonCode: REASON_ATPLUST_ZERO };
  }
  return { value: (counts.a - counts.t) / ap, reasonCode: null };
}

/** Per-letter share of the total, in percent units (0..100). Includes ambiguous. */
export function letterPercent(letter: string, counts: BaseCounts): DerivedNumber {
  const upper = letter.toUpperCase();
  if (counts.lengthBp === 0) {
    return { value: null, reasonCode: REASON_EMPTY };
  }
  let n: number;
  if (upper === 'A') n = counts.a;
  else if (upper === 'C') n = counts.c;
  else if (upper === 'G') n = counts.g;
  else if (upper === 'T') n = counts.t;
  else if (upper === 'N') n = counts.ambiguous;
  else {
    throw new InputError('ILLEGAL_BASE', `unknown letter '${letter}' for fraction`);
  }
  return { value: (100 * n) / counts.lengthBp, reasonCode: null };
}

export interface KmerCountsResult {
  /** k-mer string (uppercase) -> integer count across valid windows. */
  counts: Map<string, number>;
  /** number of valid (all-ACGT) windows; the frequency denominator. */
  validWindows: number;
  /** total number of windows scanned (valid + skipped). */
  totalWindows: number;
}

function windowIsAcgt(seq: string, k: number): boolean {
  for (let i = 0; i < k; i++) {
    if (!isAcgt(seq[i]!)) return false;
  }
  return true;
}

/**
 * Count k-mers on the reference strand. k is fixed to 2 or 3 (contract v1).
 * Returns a Map with stable key sorting helpers — callers may sort keys.
 */
export function countKmers(
  reference: string,
  k: number,
  topology: Topology,
): KmerCountsResult {
  if (k !== 2 && k !== 3) {
    throw new InputError('INVALID_RANGE', 'k-mer k must be 2 or 3 in v1', {
      details: { k: String(k) },
    });
  }
  const N = reference.length;
  const counts = new Map<string, number>();
  let validWindows = 0;
  let totalWindows = 0;
  if (N < k) {
    return { counts, validWindows, totalWindows };
  }
  if (topology === 'circular') {
    for (let st = 0; st < N; st++) {
      totalWindows++;
      let win = '';
      let ok = true;
      for (let o = 0; o < k; o++) {
        const ch = reference[(st + o) % N]!;
        win += ch;
        if (!isAcgt(ch)) ok = false;
      }
      if (ok) {
        validWindows++;
        counts.set(win, (counts.get(win) ?? 0) + 1);
      }
    }
  } else {
    for (let st = 0; st + k <= N; st++) {
      totalWindows++;
      const win = reference.slice(st, st + k);
      if (windowIsAcgt(win, k)) {
        validWindows++;
        counts.set(win, (counts.get(win) ?? 0) + 1);
      }
    }
  }
  return { counts, validWindows, totalWindows };
}

/** Sorted array of [kmer, count] pairs for deterministic output. */
export function sortedKmerEntries(result: KmerCountsResult): [string, number][] {
  return [...result.counts.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
}

/**
 * Shannon entropy (bits/base) over the reference-strand ACGT composition.
 * Range [0,2]. Unavailable when canonical == 0.
 */
export function shannonEntropy(counts: BaseCounts): DerivedNumber {
  const canon = canonicalOf(counts);
  if (canon === 0) {
    return { value: null, reasonCode: REASON_CANONICAL_ZERO };
  }
  const letters = [counts.a, counts.c, counts.g, counts.t];
  let h = 0;
  for (const n of letters) {
    if (n > 0) {
      const p = n / canon;
      h -= p * Math.log2(p);
    }
  }
  return { value: h, reasonCode: null };
}
