import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { Feature } from '../src/types.ts';
import { summarizeAnnotations, featureLabel, resistanceLinks } from '../src/analysis/annotations.ts';

function feat(partial: Partial<Feature> & { type: string }): Feature {
  return {
    id: partial.id ?? 'f0',
    recordId: 'r0',
    type: partial.type,
    label: partial.label ?? '',
    parentIds: partial.parentIds ?? [],
    location: { kind: 'range', start: 1, end: 2, startFuzz: 'exact', endFuzz: 'exact' },
    rawLocation: null,
    parts: [{ start: 0, end: 1, sourcePartId: null, strand: '+', phase: null, partialStart: false, partialEnd: false }],
    sourceParts: [],
    biologicalPartOrder: [0],
    strand: partial.strand ?? '+',
    qualifiers: partial.qualifiers ?? {},
    evidence: 'imported',
    sourceFileIds: ['f1'],
    extractionStatus: 'exact',
    diagnosticCodes: [],
  };
}

test('notProvided returns null counts', () => {
  const s = summarizeAnnotations([], 'notProvided');
  assert.equal(s.featureCount, null);
  assert.equal(s.geneCount, null);
  assert.equal(s.cdsCount, null);
  assert.equal(s.countsByType, null);
});

test('provided counts gene/CDS separately, not the feature total', () => {
  const features = [
    feat({ id: 'g1', type: 'gene', qualifiers: { gene: ['genA'] } }),
    feat({ id: 't1', type: 'transcript' }),
    feat({ id: 't2', type: 'transcript' }),
    feat({ id: 'c1', type: 'CDS' }),
    feat({ id: 'c2', type: 'CDS' }),
    feat({ id: 'c3', type: 'CDS' }),
    feat({ id: 's1', type: 'source' }),
  ];
  const s = summarizeAnnotations(features, 'provided');
  assert.equal(s.featureCount, 7);
  assert.equal(s.geneCount, 1);
  assert.equal(s.cdsCount, 3);
  assert.equal(s.countsByType!['transcript'], 2);
});

test('featureLabel fixed priority label > gene > Name > locus_tag > id', () => {
  const f = feat({ type: 'CDS', id: 'rawid', qualifiers: { label: ['L'], gene: ['G'], Name: ['N'], locus_tag: ['LT'] } });
  assert.equal(featureLabel(f), 'L');
  delete f.qualifiers.label;
  assert.equal(featureLabel(f), 'G');
  delete f.qualifiers.gene;
  assert.equal(featureLabel(f), 'N');
  delete f.qualifiers.Name;
  assert.equal(featureLabel(f), 'LT');
  delete f.qualifiers.locus_tag;
  assert.equal(featureLabel(f), 'rawid');
});

test('resistance source note produces sourceAnnotation link', () => {
  const f = feat({ type: 'gene', qualifiers: { note: ['confers ampicillin resistance'] } });
  const links = resistanceLinks([f]);
  const src = links.find((l) => l.basis === 'sourceAnnotation');
  assert.ok(src);
  assert.equal(src!.qualifierKey, 'note');
  assert.equal(src!.originalText, 'confers ampicillin resistance');
});

test('ampR name match links but does not claim phenotype', () => {
  const f = feat({ type: 'gene', qualifiers: { label: ['ampR'] } });
  const links = resistanceLinks([f]);
  const nm = links.find((l) => l.basis === 'nameMatch');
  assert.ok(nm);
  assert.equal(nm!.originalText, 'ampR');
});
