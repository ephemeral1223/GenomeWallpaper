/**
 * Composition statistics builder (task 03).
 *
 * Produces the contract `CompositionStatistics` for a reference-strand sequence
 * and topology, reusing the task-01 primitives (`countBases`, `countKmers`,
 * `shannonEntropy`, fractions/skews). The contract `KmerCounts` carries every
 * ACGT-dictionary key (16 for k=2, 64 for k=3) including zeros, plus
 * valid/skipped item counts.
 *
 * Per `docs/scientific-contract.md` §5.1/§8: k=2/3 step 1, reference strand,
 * no reverse-complement canonical merging; windows containing non-ACGT bases
 * are skipped and do not enter the frequency denominator; complexity is the
 * fixed ACGT Shannon entropy in bits/base (unavailable when canonical == 0).
 */
import type {
  BaseCounts,
  CompositionStatistics,
  DerivedNumber,
  IupacBase,
  KmerCounts,
  SymbolCounts,
  Topology,
} from '../types.ts';
import {
  countBases,
  countKmers as countKmersInternal,
  shannonEntropy,
  gcFraction,
  atFraction,
  gcSkew,
  atSkew,
} from '../statistics.ts';

const IUPAC_ORDER: IupacBase[] = ['A', 'C', 'G', 'T', 'R', 'Y', 'S', 'W', 'K', 'M', 'B', 'D', 'H', 'V', 'N'];

export function symbolCounts(reference: string): SymbolCounts {
  const out = {} as SymbolCounts;
  for (const b of IUPAC_ORDER) out[b] = 0;
  for (const ch of reference) {
    const upper = ch.toUpperCase() as IupacBase;
    if (upper in out) out[upper] = (out[upper] ?? 0) + 1;
  }
  return out;
}

/** All ACGT k-mers in lexicographic order (fixed key set, includes 0). */
function allAcgtKmers(k: 2 | 3): string[] {
  const bases = ['A', 'C', 'G', 'T'];
  const out: string[] = [];
  if (k === 2) {
    for (const a of bases) for (const b of bases) out.push(a + b);
  } else {
    for (const a of bases) for (const b of bases) for (const c of bases) out.push(a + b + c);
  }
  return out;
}

function toContractKmers(internal: ReturnType<typeof countKmersInternal>, k: 2 | 3): KmerCounts {
  const counts: Record<string, number> = {};
  for (const key of allAcgtKmers(k)) counts[key] = 0;
  for (const [key, n] of internal.counts) counts[key] = n;
  return {
    k,
    counts,
    validItems: internal.validWindows,
    skippedAmbiguousItems: internal.totalWindows - internal.validWindows,
  };
}

export function compositionStatistics(
  reference: string,
  topology: Topology,
): CompositionStatistics {
  const counts: BaseCounts = countBases(reference.toUpperCase());
  return {
    counts,
    symbolCounts: symbolCounts(reference.toUpperCase()),
    gcFraction: gcFraction(counts),
    atFraction: atFraction(counts),
    gcSkew: gcSkew(counts),
    atSkew: atSkew(counts),
    shannonBitsPerBase: shannonEntropy(counts),
    kmers: [2, 3].map((k) => toContractKmers(countKmersInternal(reference.toUpperCase(), k as 2 | 3, topology), k as 2 | 3)),
  };
}

export { gcFraction, atFraction, gcSkew, atSkew, shannonEntropy };
export type { DerivedNumber };
