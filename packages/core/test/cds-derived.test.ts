import { test } from 'vitest';
import assert from 'node:assert/strict';
import { importSources } from '../src/import/index.ts';
import type { ImportOptions, ImportSource } from '../src/import/index.ts';
import type { Feature } from '../src/types.ts';
import { groupCdsUnits, translateCdsUnit } from '../src/analysis/cds.ts';

/**
 * S03: derived translation must run on the imported location tree, table and
 * exception qualifiers, through the real parser rather than a hand-built AST.
 */

const enc = new TextEncoder();

function genbank(seqid: string, sequence: string, features: string[]): string {
  return [
    `LOCUS       ${seqid.padEnd(12)}${String(sequence.length).padStart(11)} bp    DNA     linear   PLN 01-JAN-2020`,
    'FEATURES             Location/Qualifiers',
    ...features,
    'ORIGIN',
    '        1 ' + sequence.toLowerCase(),
    '//',
    '',
  ].join('\n');
}

function load(text: string, options?: ImportOptions): Feature[] {
  const src: ImportSource[] = [{ sourceFileId: 'f', displayName: 'x.gb', bytes: enc.encode(text) }];
  const r = importSources(src, options);
  if (r.status !== 'success') throw new Error('import failed: ' + JSON.stringify(r.diagnostics));
  return r.dataset.records[0]!.features;
}

function only(units: ReturnType<typeof groupCdsUnits>) {
  assert.equal(units.length, 1);
  return units[0]!;
}

test('S03a: a CDS wrapping the origin keeps its declared reading order', () => {
  const text = genbank('CIRC', 'AAATAAATG', [
    '     CDS             join(7..9,1..6)',
    '                     /translation="MK"',
  ]);
  const features = load(text, { topologies: { CIRC: 'circular' } });
  const unit = only(groupCdsUnits(features));
  const r = translateCdsUnit(unit, 'AAATAAATG', 'dr', 'CIRC');
  // 7..9 is ATG and 1..6 is AAATAA; sorting by coordinate would yield K*M.
  assert.equal(r.derivedProtein, 'MK');
  assert.equal(r.derivedStatus, 'ready');
  assert.equal(r.importedProtein, 'MK');
  assert.ok(!r.diagnosticCodes.includes('IMPORTED_TRANSLATION_MISMATCH'));
});

test('S03b: a complete CDS translates an alternative start codon as M', () => {
  const text = genbank('ALT', 'TTGCTGTAA', ['     CDS             1..9']);
  const features = load(text);
  const r = translateCdsUnit(only(groupCdsUnits(features)), 'TTGCTGTAA', 'dr', 'ALT');
  assert.equal(r.tableId, 1);
  assert.equal(r.derivedProtein, 'ML');
  assert.equal(r.isPartial, false);
});

test('S03c: /transl_table=2 is reported, never read as table 1', () => {
  const text = genbank('TBL', 'ATGAAATAA', [
    '     CDS             1..9',
    '                     /transl_table=2',
    '                     /translation="MK"',
  ]);
  const features = load(text);
  const r = translateCdsUnit(only(groupCdsUnits(features)), 'ATGAAATAA', 'dr', 'TBL');
  assert.equal(r.tableId, 2);
  assert.equal(r.derivedStatus, 'unavailable');
  assert.equal(r.derivedProtein, null);
  assert.equal(r.reasonCode, 'UNSUPPORTED_TRANSLATION_TABLE');
  assert.equal(r.importedProtein, 'MK');
});

test('S03d: pseudo and unsupported locations are not translated as plain CDS', () => {
  const pseudo = genbank('PSE', 'ATGAAATAA', [
    '     CDS             1..9',
    '                     /pseudo',
    '                     /translation="MK"',
  ]);
  const pr = translateCdsUnit(only(groupCdsUnits(load(pseudo))), 'ATGAAATAA', 'dr', 'PSE');
  assert.equal(pr.derivedStatus, 'unavailable');
  assert.equal(pr.reasonCode, 'PSEUDOGENE');

  const ordered = genbank('ORD', 'ATGAAATAA', [
    '     CDS             order(1..3,4..9)',
    '                     /translation="MK"',
  ]);
  const of = load(ordered);
  assert.equal(of[0]!.extractionStatus, 'unsupported');
  const or = translateCdsUnit(only(groupCdsUnits(of)), 'ATGAAATAA', 'dr', 'ORD');
  assert.equal(or.derivedStatus, 'unavailable');
  assert.equal(or.reasonCode, 'UNSUPPORTED_LOCATION');
  assert.equal(or.importedProtein, 'MK');
});

test('S03e: a partial 5-prime end keeps its ordinary amino acids and flags partial', () => {
  const text = genbank('PART', 'TTGCTG', ['     CDS             <1..6']);
  const r = translateCdsUnit(only(groupCdsUnits(load(text))), 'TTGCTG', 'dr', 'PART');
  // Missing 5' end: TTG is a leucine here, it must not be forced to M.
  assert.equal(r.derivedProtein, 'LL');
  assert.equal(r.isPartial, true);
});

test('S03f: an imported protein that disagrees with the local one is reported', () => {
  const text = genbank('MIS', 'ATGAAATAA', [
    '     CDS             1..9',
    '                     /translation="MA"',
  ]);
  const r = translateCdsUnit(only(groupCdsUnits(load(text))), 'ATGAAATAA', 'dr', 'MIS');
  assert.equal(r.importedProtein, 'MA');
  assert.equal(r.derivedProtein, 'MK');
  assert.ok(r.diagnosticCodes.includes('IMPORTED_TRANSLATION_MISMATCH'));
});

test('S03g: a complete CDS with no terminal stop is diagnosed, not repaired', () => {
  const text = genbank('NOSTOP', 'ATGAAATTT', ['     CDS             1..9']);
  const r = translateCdsUnit(only(groupCdsUnits(load(text))), 'ATGAAATTT', 'dr', 'NOSTOP');
  assert.equal(r.derivedProtein, 'MKF');
  assert.ok(r.diagnosticCodes.includes('CDS_NO_TERMINAL_STOP'));
});

test('nested GenBank complements preserve the tree reading order', () => {
  const seq = 'TTTCATTTAAAA';
  const translate = (location: string) => translateCdsUnit(only(groupCdsUnits(load(genbank('NEST', seq, ['     CDS             ' + location])))), seq, 'dr', 'NEST');
  assert.equal(translate('join(complement(1..6),complement(7..12))').derivedProtein, 'MKF');
  assert.equal(translate('complement(join(1..6,7..12))').derivedProtein, 'F*MK');
});

test('GFF3 minus-strand CDS is independent of row order and rejects conflicting strands', () => {
  const seq = 'TTAAAATTNNNTCAT';
  const low = 'r\tx\tCDS\t1\t8\t.\t-\t2\tID=cds';
  const high = 'r\tx\tCDS\t12\t15\t.\t-\t0\tID=cds';
  const parse = (rows: string[]) => importSources([
    { sourceFileId: 'fa', displayName: 'r.fa', bytes: enc.encode('>r\n' + seq) },
    { sourceFileId: 'gf', displayName: 'r.gff3', bytes: enc.encode('##gff-version 3\n##sequence-region r 1 15\n' + rows.join('\n')) },
  ]);
  for (const rows of [[low, high], [high, low]]) {
    const result = parse(rows);
    assert.equal(result.status, 'success');
    if (result.status !== 'success') throw Error('unexpected import failure');
    assert.equal(translateCdsUnit(only(groupCdsUnits(result.dataset.records[0]!.features)), seq, 'dr', 'r').derivedProtein, 'MKF');
  }
  const conflict = parse([low, high.replace('\t-\t0\t', '\t+\t0\t')]);
  assert.equal(conflict.status, 'error');
  assert.equal(conflict.dataset, null);
});

test('standard three-prime fuzzy endpoint retains parts and derives complete codons', () => {
  const features = load(genbank('PART3', 'ATGAAA', ['     CDS             1..>6']));
  assert.deepEqual(features[0]!.parts.map(p => [p.start, p.end, p.partialEnd]), [[0, 6, true]]);
  const r = translateCdsUnit(only(groupCdsUnits(features)), 'ATGAAA', 'dr', 'PART3');
  assert.equal(r.derivedProtein, 'MK');
  assert.equal(r.isPartial, true);
});
