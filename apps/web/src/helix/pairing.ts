import type { HelixBase, HelixGeometry, Point3 } from './geometry.ts';

/** Textbook Watson–Crick counts, never a measurement of a molecule's conformation. */
export function canonicalHydrogenBonds(reference: string, complement: string): 2 | 3 | null {
  if (reference === 'A' && complement === 'T' || reference === 'T' && complement === 'A') return 2;
  if (reference === 'C' && complement === 'G' || reference === 'G' && complement === 'C') return 3;
  return null;
}
export interface PairingGlyph {
  instance: number; bp: number; pair: string; count: 2 | 3 | null;
  basis: 'canonical-schematic' | 'hypothetical-complement' | 'unresolved';
  computed: boolean;
  radiusNm: number;
  segments: Array<[Point3, Point3]>;
}
export function pairPoint(base: HelixBase, t: number, offsetX = 0): Point3 {
  return base.referencePoint.map((v, axis) => v + (base.complementPoint[axis]! - v) * t + (axis === 0 ? offsetX : 0)) as Point3;
}
/** One understated connector per bp; thickness encodes the textbook count. */
export function pairingGlyph(base: HelixBase, computed: boolean): PairingGlyph {
  const count = canonicalHydrogenBonds(base.reference, base.complement);
  const dashed = computed || count === null;
  return { instance: base.instance, bp: base.bp, pair: `${base.reference}–${base.complement}`, count, computed,
    basis: count === null ? 'unresolved' : computed ? 'hypothetical-complement' : 'canonical-schematic',
    // Keep the schematic count legible at the small native preview scale.
    radiusNm: count === 3 ? .030 : count === 2 ? .012 : .008,
    segments: dashed ? Array.from({length:6},(_,dash):[Point3,Point3] =>
      [pairPoint(base,dash/6+.025),pairPoint(base,(dash+1)/6-.025)]) : [[base.referencePoint,base.complementPoint]],
  };
}
export function buildPairingGlyphs(model: HelixGeometry): PairingGlyph[] {
  return model.bases.map(base => pairingGlyph(base, model.computedComplement));
}
