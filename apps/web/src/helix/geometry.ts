import { complementChar, type ViewSnapshot } from '@genome-wallpaper/core';

export const HELIX = Object.freeze({ riseNm: 0.34, radiusNm: 1, bpPerTurn: 10.5, maxBp: 112 });
export type Point3 = [number, number, number];
export interface HelixBase {
  instance: number; bp: number; reference: string; complement: string;
  referencePoint: Point3; complementPoint: Point3;
  featureIds: string[]; selected: boolean; restrictionIds: string[];
}
export interface HelixGeometry {
  datasetRevision: string; viewRevision: number; recordId: string; focusBp: number;
  strandedness: 'single' | 'double' | 'unknown';
  bases: HelixBase[]; spanNm: number; computedComplement: boolean;
}
/** Right handed about +X, with no scale/mirror hidden in the coordinates. */
export function backbonePoint(i: number, count: number, strand: 0 | 1): Point3 {
  const theta = 2 * Math.PI * i / HELIX.bpPerTurn + strand * Math.PI;
  return [(i - (count - 1) / 2) * HELIX.riseNm, Math.cos(theta), Math.sin(theta)];
}

/** Only an already committed snapshot can supply the sequence/coordinate order. */
export function buildHelix(snapshot: ViewSnapshot): HelixGeometry {
  const { detail, record, state } = snapshot;
  const count = detail.sequence.length;
  if (count < 1 || count > HELIX.maxBp || count !== state.detailWindowBp || detail.datasetRevision !== state.datasetRevision || detail.recordId !== record.id) throw Error('HELIX_WINDOW_IDENTITY');
  const indices = detail.intervals.flatMap(iv => Array.from({ length: iv.end - iv.start }, (_, i) => iv.start + i));
  if (indices.length !== count || new Set(indices).size !== count || indices.some(bp => bp < 0 || bp >= record.lengthBp)) throw Error('HELIX_WINDOW_INTERVALS');
  const features = new Map(snapshot.contextFeatures.items.map(f => [f.id, f]));
  if (snapshot.selectedFeature) features.set(snapshot.selectedFeature.id, snapshot.selectedFeature);
  const hits = new Map(snapshot.contextRestrictions.items.map(h => [h.id, h]));
  if (snapshot.selectedRestriction) hits.set(snapshot.selectedRestriction.id, snapshot.selectedRestriction);
  const bases = indices.map((bp, i): HelixBase => {
    const reference = String.fromCharCode(detail.sequence[i]!);
    const featureIds = [...features.values()].filter(f => f.type !== 'source' && f.parts.some(p => p.start <= bp && bp < p.end)).map(f => f.id).sort();
    const restrictionIds = [...hits.values()].filter(h => {
      const distance = record.topology === 'circular' ? (bp - h.recognitionStart + record.lengthBp) % record.lengthBp : bp - h.recognitionStart;
      return distance >= 0 && distance < h.recognitionLengthBp;
    }).map(h => h.id).sort();
    return { instance: i, bp, reference, complement: complementChar(reference), referencePoint: backbonePoint(i, count, 0), complementPoint: backbonePoint(i, count, 1), featureIds, restrictionIds,
      selected: bp === state.focusBp || (state.selectedFeatureId !== null && featureIds.includes(state.selectedFeatureId)) || (state.selectedRestrictionId !== null && restrictionIds.includes(state.selectedRestrictionId)) };
  });
  return { datasetRevision: state.datasetRevision, viewRevision: state.viewRevision, recordId: record.id, focusBp: state.focusBp, strandedness: record.strandedness, computedComplement: record.strandedness !== 'double', spanNm: (count - 1) * HELIX.riseNm, bases };
}

/** Stable decoration PRNG; it is never consulted for a biological identity. */
export function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => { value += 0x6D2B79F5; let x = value; x = Math.imul(x ^ x >>> 15, x | 1); x ^= x + Math.imul(x ^ x >>> 7, x | 61); return ((x ^ x >>> 14) >>> 0) / 4294967296; };
}
