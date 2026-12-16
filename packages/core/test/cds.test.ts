import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { Feature } from '../src/types.ts';
import {
  assembleCdsSequence,
  codonUsage,
  groupCdsUnits,
  translateCdsUnit,
  cdsSegments,
} from '../src/analysis/cds.ts';

function cdsFeature(opts: {
  id: string;
  parentIds?: string[];
  segments: { start: number; end: number; phase: 0 | 1 | 2 | null }[];
  strand?: '+' | '-';
  qualifiers?: Record<string, string[]>;
}): Feature {
  const parts = opts.segments.map((s, i) => ({
    start: s.start,
    end: s.end,
    sourcePartId: `${opts.id}:part:${i}`,
    strand: opts.strand ?? '+',
    phase: s.phase,
    partialStart: false,
    partialEnd: false,
  }));
  const sourceParts = opts.segments.map((s, i) => ({
    id: `${opts.id}:part:${i}`,
    partIndices: [i],
    phase: s.phase,
    sourceFileId: 'f1',
    sourceLine: i + 1,
  }));
  return {
    id: opts.id,
    recordId: 'r0',
    type: 'CDS',
    label: opts.id,
    parentIds: opts.parentIds ?? [],
    location: { kind: 'join', children: [] },
    rawLocation: null,
    parts,
    sourceParts,
    // The importer reverses the order for a minus-strand feature so it already
    // reads 5'→3'; the fixture must do the same or it does not model reality.
    biologicalPartOrder:
      (opts.strand ?? '+') === '-' ? parts.map((_, i) => parts.length - 1 - i) : parts.map((_, i) => i),
    strand: opts.strand ?? '+',
    qualifiers: opts.qualifiers ?? {},
    evidence: 'imported',
    sourceFileIds: ['f1'],
    extractionStatus: 'exact',
    diagnosticCodes: [],
  };
}

test('C12: positive strand segments phase 0,2 -> MKF (product)', () => {
  // reference = ATGA + AATTTTAA = ATGAAATTTTAA
  const ref = 'ATGAAATTTTAA';
  const f = cdsFeature({
    id: 'cds1',
    segments: [
      { start: 0, end: 4, phase: 0 },
      { start: 4, end: 12, phase: 2 },
    ],
  });
  const units = groupCdsUnits([f]);
  assert.equal(units.length, 1);
  const r = translateCdsUnit(units[0]!, ref, 'dr', 'r0', 1);
  assert.equal(r.derivedStatus, 'ready');
  assert.equal(r.derivedProtein, 'MKF');
  assert.equal(r.parentId, null);
});

test('C14: first phase 1 skips 1 -> MKF over the whole reference', () => {
  const ref = 'AATGAAATTTTAA';
  const f = cdsFeature({
    id: 'cds1',
    segments: [
      { start: 0, end: 4, phase: 1 },
      // The contract fixture covers the full 13 bp reference: stopping at 12
      // truncated the terminal stop and hid the complete-CDS check.
      { start: 4, end: 13, phase: 0 },
    ],
  });
  const r = translateCdsUnit(groupCdsUnits([f])[0]!, ref, 'dr', 'r0', 1);
  assert.equal(r.derivedProtein, 'MKF');
});

test('C13: negative strand, high-coord first -> MKF', () => {
  // reference length 20; low-coord TTAAAATT at [0,8) phase2, high-coord TCAT at [11,15) phase0
  const ref = 'TTAAAATT' + 'NNN' + 'TCAT';
  const f = cdsFeature({
    id: 'cdsN',
    strand: '-',
    segments: [
      { start: 0, end: 8, phase: 2 },
      { start: 11, end: 15, phase: 0 },
    ],
  });
  const segs = cdsSegments(f);
  // biological order: high coord first
  assert.equal(segs.length, 2);
  const r = translateCdsUnit(groupCdsUnits([f])[0]!, ref, 'dr', 'r0', 1);
  assert.equal(r.derivedProtein, 'MKF');
});

test('phase inconsistency -> PHASE_INCONSISTENT, no derived protein', () => {
  const ref = 'ATGAAATTTTAA';
  const f = cdsFeature({
    id: 'cds1',
    segments: [
      { start: 0, end: 4, phase: 0 },
      { start: 4, end: 12, phase: 1 },
    ],
  });
  const r = translateCdsUnit(groupCdsUnits([f])[0]!, ref, 'dr', 'r0', 1);
  assert.equal(r.derivedStatus, 'unavailable');
  assert.equal(r.derivedProtein, null);
  assert.equal(r.reasonCode, 'PHASE_INCONSISTENT');
});

test('multi-Parent CDS participates in both parent units', () => {
  const shared = cdsFeature({
    id: 'cdsS',
    parentIds: ['tx1', 'tx2'],
    segments: [{ start: 0, end: 3, phase: 0 }],
  });
  const units = groupCdsUnits([shared]);
  assert.equal(units.length, 2);
  const parents = units.map((u) => u.parentId).sort();
  assert.deepEqual(parents, ['tx1', 'tx2']);
});

test('imported translation preserved as product form', () => {
  const f = cdsFeature({
    id: 'cds1',
    segments: [{ start: 0, end: 3, phase: 0 }],
    qualifiers: { translation: ['M'] },
  });
  const r = translateCdsUnit(groupCdsUnits([f])[0]!, 'ATG', 'dr', 'r0', 1);
  assert.equal(r.importedProtein, 'M');
});

test('mixed-strand unit reports MIXED_STRAND diagnostic', () => {
  // Two CDS features share parent tx1 but lie on opposite strands, so the unit
  // is genuinely mixed-strand and must carry a MIXED_STRAND diagnostic rather
  // than silently picking one strand.
  const plus = cdsFeature({
    id: 'cdsPlus',
    parentIds: ['tx1'],
    segments: [{ start: 0, end: 6, phase: 0 }],
    strand: '+',
  });
  const minus = cdsFeature({
    id: 'cdsMinus',
    parentIds: ['tx1'],
    segments: [{ start: 10, end: 16, phase: 0 }],
    strand: '-',
  });
  const units = groupCdsUnits([plus, minus]);
  assert.equal(units.length, 1);
  const unit = units[0]!;
  assert.equal(unit.parentId, 'tx1');
  const r = translateCdsUnit(unit, 'ATGAAATTTTAA' + 'TTTTCCAATGTT', 'dr', 'r0', 1);
  assert.ok(
    r.diagnosticCodes.includes('MIXED_STRAND'),
    `expected MIXED_STRAND in ${JSON.stringify(r.diagnosticCodes)}`,
  );
  // A single-strand unit must NOT carry the diagnostic.
  const single = cdsFeature({ id: 'cds1', segments: [{ start: 0, end: 3, phase: 0 }] });
  const rs = translateCdsUnit(groupCdsUnits([single])[0]!, 'ATG', 'dr', 'r0', 1);
  assert.ok(!rs.diagnosticCodes.includes('MIXED_STRAND'));
});

test('codon usage shares the phase assembly with translation', () => {
  const ref = 'ATGAAATTTTAA';
  const f = cdsFeature({
    id: 'cds1',
    segments: [
      { start: 0, end: 4, phase: 0 },
      { start: 4, end: 12, phase: 2 },
    ],
  });
  const unit = groupCdsUnits([f])[0]!;
  const assembly = assembleCdsSequence(unit, ref);
  assert.equal(assembly.sequence, 'ATGAAATTTTAA');
  assert.equal(assembly.partial, false);
  const usage = codonUsage(assembly.sequence!, 1);
  assert.equal(usage.totalCodons, 4);
  assert.deepEqual(usage.counts, { ATG: 1, AAA: 1, TTT: 1, TAA: 1 });
  assert.equal(usage.stopCodons, 1);
  assert.equal(usage.leftoverBases, 0);
  assert.equal(usage.skippedAmbiguousCodons, 0);
  assert.equal(translateCdsUnit(unit, ref, 'dr', 'r0', 1).derivedProtein, 'MKF');
});

test('codon usage reports ambiguous codons and a trailing partial codon', () => {
  const usage = codonUsage('ATGNNNTA', 1);
  assert.equal(usage.totalCodons, 1);
  assert.equal(usage.skippedAmbiguousCodons, 1);
  assert.equal(usage.leftoverBases, 2);
  assert.deepEqual(usage.counts, { ATG: 1 });
});

test('codon usage honours the first-segment phase through the shared assembly', () => {
  const ref = 'AATGAAATTTTAA';
  const f = cdsFeature({
    id: 'cds1',
    segments: [
      { start: 0, end: 4, phase: 1 },
      { start: 4, end: 13, phase: 0 },
    ],
  });
  const assembly = assembleCdsSequence(groupCdsUnits([f])[0]!, ref);
  // 'AATG' with phase 1 keeps 'ATG'; the second segment appends 'AAATTTTAA'.
  assert.equal(assembly.sequence, 'ATGAAATTTTAA');
  assert.equal(assembly.partial, false);
  assert.equal(codonUsage(assembly.sequence!, 1).totalCodons, 4);
  assert.equal(codonUsage(assembly.sequence!, 1).leftoverBases, 0);
});
