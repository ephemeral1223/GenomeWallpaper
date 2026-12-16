/**
 * Fixed restriction enzyme catalog (task 03).
 *
 * Six core enzymes are hand-verified (EcoRI, EcoRV, BamHI, HindIII, BsaI,
 * BsmBI). Offsets are relative to the motif's left reference-coordinate
 * boundary (NOT Biopython's `fst3`). Source/version are recorded for the
 * release manifest.
 *
 * Per `docs/scientific-contract.md` §6 fixed table:
 *   EcoRI  GAATTC (1,5); EcoRV GATATC (3,3); BamHI GGATCC (1,5);
 *   HindIII AAGCTT (1,5); BsaI GGTCTC (7,11); BsmBI CGTCTC (7,11).
 */
import type { RestrictionEnzyme } from '../types.ts';

export const ENZYME_CATALOG: RestrictionEnzyme[] = [
  { id: 'EcoRI', name: 'EcoRI', recognitionIupac: 'GAATTC', topCutOffset: 1, bottomCutOffset: 5, source: 'fixed-v1', sourceVersion: '2026-10-31' },
  { id: 'EcoRV', name: 'EcoRV', recognitionIupac: 'GATATC', topCutOffset: 3, bottomCutOffset: 3, source: 'fixed-v1', sourceVersion: '2026-10-31' },
  { id: 'BamHI', name: 'BamHI', recognitionIupac: 'GGATCC', topCutOffset: 1, bottomCutOffset: 5, source: 'fixed-v1', sourceVersion: '2026-10-31' },
  { id: 'HindIII', name: 'HindIII', recognitionIupac: 'AAGCTT', topCutOffset: 1, bottomCutOffset: 5, source: 'fixed-v1', sourceVersion: '2026-10-31' },
  { id: 'BsaI', name: 'BsaI', recognitionIupac: 'GGTCTC', topCutOffset: 7, bottomCutOffset: 11, source: 'fixed-v1', sourceVersion: '2026-10-31' },
  { id: 'BsmBI', name: 'BsmBI', recognitionIupac: 'CGTCTC', topCutOffset: 7, bottomCutOffset: 11, source: 'fixed-v1', sourceVersion: '2026-10-31' },
];

export const ENZYME_CATALOG_VERSION = 'fixed-v1';

export function getEnzyme(id: string): RestrictionEnzyme | undefined {
  return ENZYME_CATALOG.find((e) => e.id === id);
}
