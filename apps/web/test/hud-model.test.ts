import { describe, expect, test } from 'vitest';
import { buildHudModel, buildHudModelFromDataset, dinucleotideCells, letterPercents } from '../src/data/hud-model.ts';
import { importFile } from '../../../packages/core/src/index.ts';
import { DEMO_GENBANK, DEMO_GENBANK_SHA256 } from '../src/data/demo-genbank.ts';
import { REFERENCE_SCENARIO } from '../src/harness/scenario.ts';
import { reverseComplement } from '../../../packages/core/src/alphabet.ts';
import { metricColumns, trackRows } from '../src/hud/view-model.ts';

const model = buildHudModel(DEMO_GENBANK, REFERENCE_SCENARIO);

test('shared empty annotation arrays cannot reuse bins from a different reference', () => {
  const imported = importFile(new TextEncoder().encode('>same\n' + 'A'.repeat(100)), 'same.fa', 'same');
  if (imported.status !== 'success') throw Error('fixture failed');
  const dataset = imported.dataset;
  const first = buildHudModelFromDataset(dataset, REFERENCE_SCENARIO);
  const second = buildHudModelFromDataset({ ...dataset, records: dataset.records.map(record => ({ ...record, sequence: new TextEncoder().encode('G'.repeat(100)) })) }, REFERENCE_SCENARIO);
  expect(first.globalBins.every(bin => bin.gcFraction === 0)).toBe(true);
  expect(second.globalBins.every(bin => bin.gcFraction === 1)).toBe(true);
});

test('context annotation metric uses the complete total instead of its page', () => {
  expect(metricColumns({ ...model, contextFeatureTotal: 1200, contextFeatures: model.contextFeatures.slice(0, 2) }).find(column => column.key === 'FEAT')?.context).toBe('1200');
});

test('origin-spanning tracks retain both real parts without filling the gap', () => {
  const rows = trackRows([{ id: 'origin', label: 'origin', type: 'gene', strand: '-', parts: [{ start: 980, end: 1000 }, { start: 0, end: 10 }] }], 950, 100, 1000);
  expect(rows.map(row => [row.left, row.width])).toEqual([[0.3, 0.2], [0.5, 0.1]]);
  expect(rows.every(row => row.id === 'origin')).toBe(true);
});

describe('demo record identity', () => {
  test('is the real pBR322 record', () => {
    expect(DEMO_GENBANK_SHA256).toBe('7660b0fe95a91d492b102192dc72924508a69fda762988aa0923b3d5cc2073f6');
    expect(model.lengthBp).toBe(4361);
    expect(model.topology).toBe('circular');
    expect(model.accession).toBe('J01749');
    expect(model.version).toBe('J01749.1');
    expect(model.recordName).toBe('SYNPBR322');
    expect(model.sourceFormat).toBe('genbank');
    expect(model.featureCount).toBe(50);
  });

  test('annotation is imported, not invented', () => {
    expect(model.annotation.annotationStatus).toBe('provided');
    expect(model.annotation.featureCount).toBe(50);
    expect(model.annotation.geneCount).toBeGreaterThanOrEqual(0);
    expect(model.diagnostics.error).toBe(0);
  });

  test('qualifier quotes are stripped, so labels are display text', () => {
    expect(model.features.some((f) => f.label.includes('"'))).toBe(false);
    expect(model.resistance.length).toBeGreaterThan(0);
    for (const link of model.resistance) expect(link.label.includes('"')).toBe(false);
  });

  test('the record-wide source feature never becomes the current annotation', () => {
    expect(model.currentFeature?.type).not.toBe('source');
    expect(model.contextFeatures.some((f) => f.type === 'source')).toBe(false);
  });
});

describe('composition', () => {
  test('counts cover the whole record exactly once', () => {
    const c = model.composition.counts;
    expect(c.a + c.c + c.g + c.t + c.ambiguous).toBe(4361);
    expect(c.lengthBp).toBe(4361);
  });

  test('pBR322 GC is about 53.6% and skew values are real numbers', () => {
    const gc = model.composition.gcFraction.value;
    expect(gc).not.toBeNull();
    expect(gc as number).toBeGreaterThan(0.52);
    expect(gc as number).toBeLessThan(0.55);
    expect(model.composition.gcSkew.value).not.toBeNull();
    expect(model.composition.shannonBitsPerBase.value).toBeGreaterThan(1.8);
  });

  test('sixteen dinucleotide cells sum to 1 over valid windows', () => {
    const cells = dinucleotideCells(model.dinucleotide);
    expect(cells).toHaveLength(16);
    const total = cells.reduce((sum, c) => sum + c.fraction, 0);
    expect(total).toBeCloseTo(1, 10);
    expect(model.dinucleotide.validItems).toBe(4361);
  });

  test('letter percents use length as denominator', () => {
    const rows = letterPercents(model.composition.counts);
    const sum = rows.reduce((acc, r) => acc + (r.percent ?? 0), 0);
    expect(sum).toBeCloseTo(100, 6);
  });
});

describe('windows', () => {
  test('detail window is the fixed 56 bp around focus 99', () => {
    expect(model.detail.lengthBp).toBe(56);
    expect(model.detail.start).toBe(72);
    expect(model.detail.sequence).toHaveLength(56);
    // Both lines share coordinate order: plus 5′→3′, paired strand 3′→5′.
    expect(model.detail.complement).toBe(reverseComplement(model.detail.sequence).split('').reverse().join(''));
    expect(model.detail.intervals).toEqual([{ start: 72, end: 128 }]);
  });

  test('context window is 2048 bp and wraps the origin from focus 99', () => {
    expect(model.context.lengthBp).toBe(2048);
    expect(model.context.intervals).toHaveLength(2);
    expect(model.context.intervals[0]).toEqual({ start: 3437, end: 4361 });
    expect(model.context.intervals[1]).toEqual({ start: 0, end: 1124 });
    expect(model.context.start).toBe(3437);
    const c = model.context.counts;
    expect(c.a + c.c + c.g + c.t + c.ambiguous).toBe(2048);
  });

  test('focus base is the reference base at 0-based 99', () => {
    expect(model.focusBase.position1).toBe(100);
    expect(model.focusBase.base).toBe(model.detail.sequence[99 - 72]);
    expect(model.focusBase.complement).toBe(reverseComplement(model.focusBase.base));
  });
});

describe('restriction sites (real scan)', () => {
  test('the six first-batch enzymes are all present with stable offsets', () => {
    expect(model.enzymes.map((e) => e.name)).toEqual(['EcoRI', 'EcoRV', 'BamHI', 'HindIII', 'BsaI', 'BsmBI']);
    expect(model.enzymes.map((e) => e.topCutOffset + '/' + e.bottomCutOffset)).toEqual([
      '1/5',
      '3/3',
      '1/5',
      '1/5',
      '7/11',
      '7/11',
    ]);
  });

  test('pBR322 has exactly one circular EcoRI site crossing the origin', () => {
    const hits = model.restrictions.filter((h) => h.enzymeId === 'EcoRI');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.recognitionStart).toBe(4358);
    expect(hits[0]?.topCutBoundary).toBe(4359);
    expect(hits[0]?.bottomCutBoundary).toBe(4363 - 4361);
    expect(model.enzymes[0]?.nearest?.enzymeId).toBe('EcoRI');
  });
});

describe('series', () => {
  test('global GC series covers the record with 24 bins', () => {
    expect(model.globalBins).toHaveLength(24);
    expect(model.globalBins[0]?.start).toBe(0);
    expect(model.globalBins[model.globalBins.length - 1]?.end).toBe(4361);
    expect(model.globalBins.every((b) => b.gcFraction === null || (b.gcFraction >= 0 && b.gcFraction <= 1))).toBe(true);
  });

  test('context series has 32 bins covering 2048 bp', () => {
    expect(model.contextBins).toHaveLength(32);
    expect(model.contextBins[model.contextBins.length - 1]?.end).toBe(2048);
    expect(model.contextBins.reduce((sum, b) => sum + b.featureCount, 0)).toBeGreaterThan(0);
  });
});
