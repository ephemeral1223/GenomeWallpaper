/**
 * Annotation summary and resistance-link helpers (task 03).
 *
 * Per `docs/scientific-contract.md` §5.2 and the interface contract:
 *   - gene / CDS / transcript / exon / other features counted separately;
 *     source/region do NOT participate in default neighbour ranking.
 *   - display name priority is fixed: label → gene → Name → locus_tag →
 *     original ID → type + UI coordinate (centralised here, tested once).
 *   - notProvided → every count is null; provided may be 0; partial counts only
 *     the provided entries.
 *   - Resistance links only *locate* the original annotation text — never
 *     assert a phenotype from a gene-name string. `nameMatch` is legitimate for
 *     linking but must not claim resistance.
 */
import type { AnnotationSummary, Feature, ResistanceAnnotationLink } from '../types.ts';

const ENTITY_ORDER = ['gene', 'CDS', 'transcript', 'exon'] as const;

/** Fixed display-name priority. Falls back to type + UI coordinate. */
export function featureLabel(f: Feature): string {
  for (const key of ['label', 'gene', 'Name', 'locus_tag'] as const) {
    const v = f.qualifiers[key]?.[0];
    if (v && v.trim().length > 0) return v.trim();
  }
  if (f.id) return f.id;
  const first = f.parts[0];
  if (first) {
    const uiStart = first.start + 1;
    const uiEnd = first.end;
    return `${f.type}:${uiStart}..${uiEnd}`;
  }
  return f.type;
}

export function summarizeAnnotations(
  features: Feature[],
  annotationStatus: AnnotationSummary['annotationStatus'],
): AnnotationSummary {
  if (annotationStatus === 'notProvided') {
    return {
      annotationStatus,
      featureCount: null,
      geneCount: null,
      cdsCount: null,
      countsByType: null,
    };
  }

  const countsByType: Record<string, number> = {};
  let geneCount = 0;
  let cdsCount = 0;

  countsByType['transcript'] = 0;
  countsByType['exon'] = 0;

  for (const f of features) {
    const t = f.type;
    countsByType[t] = (countsByType[t] ?? 0) + 1;
    if (t === 'gene') geneCount++;
    else if (t === 'CDS') cdsCount++;
  }

  return {
    annotationStatus,
    featureCount: features.length,
    geneCount,
    cdsCount,
    countsByType,
  };
}

const RESISTANCE_KEYWORDS = [
  'antibiotic', 'resistance', 'ampicillin', 'kanamycin', 'chloramphenicol',
  'tetracycline', 'streptomycin', 'gentamicin', 'carbenicillin', 'erythromycin',
];

/** Marker-like tokens for name matching (link only, never a phenotype claim). */
const NAME_MARKER_PATTERN = /(amp|kan|tet|cat|bla|aac|aph|erm|str|gen)[A-Za-z0-9]*/i;

const SOURCE_QUALIFIER_KEYS = ['note', 'product', 'function', 'gene', 'label'];

export function resistanceLinks(features: Feature[]): ResistanceAnnotationLink[] {
  const links: ResistanceAnnotationLink[] = [];
  const seen = new Set<string>();
  for (const f of features) {
    for (const key of SOURCE_QUALIFIER_KEYS) {
      const values = f.qualifiers[key];
      if (!values) continue;
      for (const v of values) {
        if (RESISTANCE_KEYWORDS.some((kw) => v.toLowerCase().includes(kw))) {
          const sig = `${f.id}|${key}|${v}`;
          if (seen.has(sig)) continue;
          seen.add(sig);
          links.push({
            featureId: f.id,
            sourceFileIds: f.sourceFileIds,
            qualifierKey: key,
            originalText: v,
            basis: 'sourceAnnotation',
          });
        }
      }
    }
    // name/label match: link the identifying original text only (no phenotype claim)
    const label = featureLabel(f);
    if (NAME_MARKER_PATTERN.test(label)) {
      const sig = `${f.id}|label|${label}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      links.push({
        featureId: f.id,
        sourceFileIds: f.sourceFileIds,
        qualifierKey: 'label',
        originalText: label,
        basis: 'nameMatch',
      });
    }
  }
  return links;
}
