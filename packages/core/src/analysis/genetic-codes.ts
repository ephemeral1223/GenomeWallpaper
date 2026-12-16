/**
 * Fixed genetic code tables for v1 local translation (tables 1 and 11 only).
 *
 * Per `docs/scientific-contract.md` §5.3: local derived translation supports
 * only tables 1 and 11; all others return unsupported (never silently treated
 * as table 1). Table data is fixed and versioned, never fetched at runtime.
 */

export type GeneticTableId = 1 | 11;
export type AminoAcid = string; // one-letter code, or '*' for stop (peptide*natura)

const TABLE_1: Record<string, string> = {
  TTT: 'F', TTC: 'F', TTA: 'L', TTG: 'L', TCT: 'S', TCC: 'S', TCA: 'S', TCG: 'S',
  TAT: 'Y', TAC: 'Y', TAA: '*', TAG: '*', TGT: 'C', TGC: 'C', TGA: '*', TGG: 'W',
  CTT: 'L', CTC: 'L', CTA: 'L', CTG: 'L', CCT: 'P', CCC: 'P', CCA: 'P', CCG: 'P',
  CAT: 'H', CAC: 'H', CAA: 'Q', CAG: 'Q', CGT: 'R', CGC: 'R', CGA: 'R', CGG: 'R',
  ATT: 'I', ATC: 'I', ATA: 'I', ATG: 'M', ACT: 'T', ACC: 'T', ACA: 'T', ACG: 'T',
  AAT: 'N', AAC: 'N', AAA: 'K', AAG: 'K', AGT: 'S', AGC: 'S', AGA: 'R', AGG: 'R',
  GTT: 'V', GTC: 'V', GTA: 'V', GTG: 'V', GCT: 'A', GCC: 'A', GCA: 'A', GCG: 'A',
  GAT: 'D', GAC: 'D', GAA: 'E', GAG: 'E', GGT: 'G', GGC: 'G', GGA: 'G', GGG: 'G',
};

/** Table 11 differs from table 1 only in start codons (same amino acids). */
const TABLE_11: Record<string, string> = { ...TABLE_1 };

export const GENETIC_TABLES: Record<GeneticTableId, Record<string, string>> = {
  1: TABLE_1,
  11: TABLE_11,
};

export const STOP_CODONS = new Set(['TAA', 'TAG', 'TGA']);

/** Start codon sets per table (fully written out, fixed). */
export const START_CODONS: Record<GeneticTableId, Set<string>> = {
  1: new Set(['ATG', 'TTG', 'CTG']),
  11: new Set(['ATG', 'GTG', 'TTG', 'CTG', 'ATT', 'ATC', 'ATA']),
};

const ACGT = new Set(['A', 'C', 'G', 'T']);

export function isAmbiguousCodon(codon: string): boolean {
  if (codon.length !== 3) return false;
  for (const ch of codon) {
    if (!ch) return true;
    if (!ACGT.has(ch.toUpperCase())) return true;
  }
  return false;
}

export function isStop(codon: string): boolean {
  if (isAmbiguousCodon(codon)) return false;
  return STOP_CODONS.has(codon.toUpperCase());
}

export function isStart(codon: string, tableId: GeneticTableId): boolean {
  return START_CODONS[tableId]!.has(codon.toUpperCase());
}

/** Amino acid for a single unambiguous codon; null when ambiguous/unknown. */
export function aminoAcid(codon: string, tableId: GeneticTableId): string | null {
  if (isAmbiguousCodon(codon)) return null;
  return GENETIC_TABLES[tableId]![codon.toUpperCase()] ?? null;
}
