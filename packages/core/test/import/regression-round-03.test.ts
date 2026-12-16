import { test } from 'vitest';
import assert from 'node:assert/strict';
import { importSources, parseGenbank, parseGff3 } from '../../src/import/index.ts';
import type { ImportOptions, ImportSource } from '../../src/import/index.ts';
import { locationParts, parseLocationNode } from '../../src/import/location.ts';
import { cdsSegments } from '../../src/analysis/cds.ts';

/**
 * Regressions for defects found while reviewing tasks 02-05. Each case fails
 * against the pre-review implementation and pins the corrected behaviour.
 */

const enc = new TextEncoder();

function bytes(s: string): Uint8Array {
  return enc.encode(s);
}

function lines(ls: string[]): string {
  return ls.join('\n') + '\n';
}

function succeed(src: ImportSource[], options?: ImportOptions) {
  const r = importSources(src, options);
  if (r.status !== 'success') throw new Error('expected success, got ' + JSON.stringify(r.diagnostics));
  return r;
}

test('GFF3: multi-line embedded ##FASTA keeps every line, not just the last', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region seq1 1 12',
    'seq1\ttest\tgene\t1\t12\t.\t+\t.\tID=g1',
    '##FASTA',
    '>seq1',
    'ACGTAC',
    'GTACGT',
  ]);
  const r = parseGff3(gff, 'f1');
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0]!.sequence, 'ACGTACGTACGT');
});

test('GenBank: header continuation lines are preserved in rawMetadata', () => {
  const gb = lines([
    'LOCUS       TESTREC                  7 bp    DNA     linear   PLN 01-JAN-2020',
    'DEFINITION  first line',
    '            second line',
    'ACCESSION   TESTREC',
    'FEATURES             Location/Qualifiers',
    '     gene            1..7',
    'ORIGIN',
    '        1 acgtacg',
    '//',
  ]);
  const r = parseGenbank(gb, 'f1', 0);
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0]!.rawMetadata['DEFINITION']?.[0], 'first line second line');
});

test('location: join of complements and complement of join have distinct reading orders', () => {
  const nested = locationParts(parseLocationNode('join(complement(1..3),complement(5..7))'), 10, 'linear');
  assert.equal(nested.strand, '-');
  assert.deepEqual(nested.parts.map((p) => [p.start, p.end, p.strand]), [[0, 3, '-'], [4, 7, '-']]);
  assert.deepEqual(nested.biologicalPartOrder, [0, 1]);

  const root = locationParts(parseLocationNode('complement(join(1..3,5..7))'), 10, 'linear');
  assert.equal(root.strand, '-');
  assert.deepEqual(root.biologicalPartOrder, [1, 0]);

  const plus = locationParts(parseLocationNode('join(1..3,5..7)'), 10, 'linear');
  assert.equal(plus.strand, '+');
  assert.deepEqual(plus.biologicalPartOrder, [0, 1]);
});

test('CDS: a source part wrapping the origin contributes both display parts', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region seq1 1 10',
    'seq1\ttest\tCDS\t8\t12\t.\t+\t0\tID=cds1',
    '##FASTA',
    '>seq1',
    'AAACCCGGGT',
  ]);
  const r = parseGff3(gff, 'f1', { topologies: { seq1: 'circular' } });
  const feature = r.records[0]!.features[0]!;
  const segs = cdsSegments(feature);
  assert.deepEqual(segs.map((s) => [s.start, s.end]), [[7, 10], [0, 2]]);
  assert.equal(new Set(segs.map((s) => s.groupKey)).size, 1);
  assert.equal(segs.reduce((a, s) => a + (s.end - s.start), 0), 5);
});

test('manifest: datasetRevision is content-addressed, not a constant', () => {
  const one = succeed([{ sourceFileId: 'f', displayName: 'a.fa', bytes: bytes('>a\nACGT\n') }]);
  const two = succeed([{ sourceFileId: 'f', displayName: 'a.fa', bytes: bytes('>a\nACGT\n') }]);
  const other = succeed([{ sourceFileId: 'f', displayName: 'a.fa', bytes: bytes('>a\nACGA\n') }]);
  assert.equal(one.dataset.manifest.datasetRevision, two.dataset.manifest.datasetRevision);
  assert.notEqual(one.dataset.manifest.datasetRevision, other.dataset.manifest.datasetRevision);
  assert.match(one.dataset.manifest.datasetRevision, /^rev-[0-9a-f]{16}$/);
});

function fail(src: ImportSource[]) {
  const r = importSources(src);
  if (r.status !== 'error') throw new Error('expected error, got success');
  assert.equal(r.dataset, null);
  return r.diagnostics;
}

test('import: annotation without a reference fails the batch instead of succeeding empty', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region seq1 1 20',
    'seq1\ttest\tgene\t1\t20\t.\t+\t.\tID=g1',
  ]);
  const d = fail([{ sourceFileId: 'f', displayName: 'a.gff3', bytes: bytes(gff) }]);
  assert.ok(d.some((x) => x.code === 'RECORD_SEQUENCE_UNAVAILABLE' && x.severity === 'error'));
});

test('import: an RNA record fails the batch instead of being relabelled DNA', () => {
  const gb = lines([
    'LOCUS       RNAREC                   4 bp    RNA     linear   PLN 01-JAN-2020',
    'ACCESSION   RNAREC',
    'FEATURES             Location/Qualifiers',
    '     gene            1..4',
    'ORIGIN',
    '        1 acgt',
    '//',
  ]);
  const d = fail([{ sourceFileId: 'f', displayName: 'a.gb', bytes: bytes(gb) }]);
  assert.ok(d.some((x) => x.code === 'MOLECULE_NOT_DNA' && x.severity === 'error'));
});

test('import: embedded GFF3 bases must be legal IUPAC DNA', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region s 1 4',
    's\tt\tgene\t1\t4\t.\t+\t.\tID=g1',
    '##FASTA',
    '>s',
    'AC-U',
  ]);
  const d = fail([{ sourceFileId: 'f', displayName: 'a.gff3', bytes: bytes(gff) }]);
  assert.ok(d.some((x) => x.code === 'IMPORT_ILLEGAL_LETTER' || x.code === 'GFF3_LENGTH_MISMATCH'));
});

test('import: declared length that disagrees with the reference fails', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region s 1 4',
    's\tt\tgene\t1\t4\t.\t+\t.\tID=g1',
  ]);
  const d = fail([
    { sourceFileId: 'r', displayName: 's.fa', bytes: bytes('>s\nAC\n') },
    { sourceFileId: 'g', displayName: 's.gff3', bytes: bytes(gff) },
  ]);
  assert.ok(d.some((x) => x.code === 'IMPORT_LENGTH_MISMATCH'));
});

test('import: a seqid defined with bases twice is rejected, identical or not', () => {
  const conflict = fail([
    { sourceFileId: 'a', displayName: 'a.fa', bytes: bytes('>r\nACGT\n') },
    { sourceFileId: 'b', displayName: 'b.fa', bytes: bytes('>r\nTTTT\n') },
  ]);
  assert.ok(conflict.some((x) => x.code === 'IMPORT_SEQUENCE_MISMATCH'));
  const duplicate = fail([
    { sourceFileId: 'a', displayName: 'a.fa', bytes: bytes('>r\nACGT\n') },
    { sourceFileId: 'b', displayName: 'b.fa', bytes: bytes('>r\nACGT\n') },
  ]);
  assert.ok(duplicate.some((x) => x.code === 'IMPORT_DUPLICATE_SEQID'));
});

test('import: annotation order does not change the dataset or its revision', () => {
  const fa = bytes('>s\nACGTACGTACGT\n');
  const gff = lines([
    '##gff-version 3',
    '##sequence-region s 1 12',
    's\tt\tgene\t1\t12\t.\t+\t.\tID=g1',
  ]);
  const fastaFirst = succeed([
    { sourceFileId: 'r', displayName: 's.fa', bytes: fa },
    { sourceFileId: 'g', displayName: 's.gff3', bytes: bytes(gff) },
  ]);
  const gffFirst = succeed([
    { sourceFileId: 'g', displayName: 's.gff3', bytes: bytes(gff) },
    { sourceFileId: 'r', displayName: 's.fa', bytes: fa },
  ]);
  for (const r of [fastaFirst, gffFirst]) {
    assert.equal(r.dataset.records[0]!.summary.annotationStatus, 'provided');
    assert.equal(r.dataset.records[0]!.features.length, 1);
  }
  assert.equal(fastaFirst.dataset.manifest.datasetRevision, gffFirst.dataset.manifest.datasetRevision);
});

test('import: the same bytes read as linear and circular are different revisions', () => {
  const fa = bytes('>s\nACGTACGT\n');
  const linear = succeed([{ sourceFileId: 'r', displayName: 's.fa', bytes: fa }], { topologies: { s: 'linear' } });
  const circular = succeed([{ sourceFileId: 'r', displayName: 's.fa', bytes: fa }], { topologies: { s: 'circular' } });
  assert.notEqual(linear.dataset.manifest.datasetRevision, circular.dataset.manifest.datasetRevision);
  const summary = circular.dataset.records[0]!.summary;
  assert.equal(summary.topology, 'circular');
  assert.equal(summary.topologySource, 'userOverride');
  const plain = succeed([{ sourceFileId: 'r', displayName: 's.fa', bytes: fa }]);
  assert.equal(plain.dataset.records[0]!.summary.topologySource, 'unknown');
});

test('GFF3: a percent-encoded comma stays inside one attribute value', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region s 1 4',
    's\tt\tgene\t1\t4\t.\t+\t.\tID=g1;Name=a%2Cb+c',
    '##FASTA',
    '>s',
    'ACGT',
  ]);
  const rec = parseGff3(gff, 'f1').records[0]!;
  const gene = rec.features.find((f) => f.id === 'g1')!;
  assert.deepEqual(gene.qualifiers['Name'], ['a,b+c']);
});

test('GFF3: a parent cycle reachable only through the second Parent is still detected', () => {
  const gff = lines([
    '##gff-version 3',
    '##sequence-region s 1 12',
    's\tt\tmRNA\t1\t12\t.\t+\t.\tID=a;Parent=c,b',
    's\tt\tmRNA\t1\t12\t.\t+\t.\tID=b;Parent=a',
    's\tt\tgene\t1\t12\t.\t+\t.\tID=c',
    '##FASTA',
    '>s',
    'ACGTACGTACGT',
  ]);
  const d = fail([{ sourceFileId: 'g', displayName: 's.gff3', bytes: bytes(gff) }]);
  assert.ok(d.some((x) => x.code === 'GFF3_PARENT_CYCLE'));
});

test('GenBank: a multi-token ACCESSION line keeps its key and yields accession', () => {
  const gb = lines([
    'LOCUS       TESTREC                  7 bp    DNA     linear   PLN 01-JAN-2020',
    'ACCESSION   J01749 K00005 L08654',
    'VERSION     J01749.1',
    'BASE COUNT        2 a          2 c          2 g          1 t',
    'FEATURES             Location/Qualifiers',
    '     gene            1..7',
    'ORIGIN',
    '        1 acgtacg',
    '//',
  ]);
  const rec = parseGenbank(gb, 'f1', 0).records[0]!;
  assert.equal(rec.rawMetadata['ACCESSION']?.[0], 'J01749 K00005 L08654');
  assert.equal(rec.accession, 'J01749');
  assert.equal(rec.rawMetadata['VERSION']?.[0], 'J01749.1');
  assert.ok(rec.rawMetadata['BASE COUNT']?.[0]?.startsWith('2 a'));
});

test('GenBank: qualifier quotes are delimiters, translation lines concatenate verbatim', () => {
  const gb = lines([
    'LOCUS       TESTREC                  7 bp    DNA     linear   PLN 01-JAN-2020',
    'ACCESSION   TESTREC',
    'FEATURES             Location/Qualifiers',
    '     CDS             1..7',
    '                     /label="tet"',
    '                     /product="tetracycline',
    '                     resistance protein"',
    '                     /translation="MKV',
    '                     LAA"',
    'ORIGIN',
    '        1 atgaaag',
    '//',
  ]);
  const feature = parseGenbank(gb, 'f1', 0).records[0]!.features[0]!;
  assert.equal(feature.label, 'tet');
  assert.equal(feature.qualifiers['product']?.[0], 'tetracycline resistance protein');
  assert.equal(feature.qualifiers['translation']?.[0], 'MKVLAA');
});
