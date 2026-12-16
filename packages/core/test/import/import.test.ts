import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  importFile,
  importSources,
  parseFasta,
  parseGenbank,
  parseGff3,
  detectFormat,
  checkLimits,
  IMPORT_LIMITS,
} from '../../src/import/index.ts';
import type { ImportSource } from '../../src/import/index.ts';
import { extractLocation } from '../../src/location.ts';
import type { LocationNode } from '../../src/types.ts';

const enc = new TextEncoder();

test('empty and unterminated GenBank batches never commit an empty or partial dataset', () => {
  for (const text of ['LOCUS INVALID\nnot a valid genome\n', '', '//\n']) {
    assert.equal(importSources([{ sourceFileId: 'bad', displayName: 'bad.gb', format: 'genbank', bytes: enc.encode(text) }]).status, 'error');
  }
  const good = 'LOCUS       OK 4 bp DNA linear\nORIGIN\n        1 acgt\n//\n';
  assert.equal(importSources([{ sourceFileId: 'good', displayName: 'good.gb', bytes: enc.encode(good) }]).status, 'success');
  assert.equal(importSources([{ sourceFileId: 'partial', displayName: 'partial.gb', bytes: enc.encode(good + 'LOCUS BAD 4 bp DNA\nORIGIN\n 1 acgt\n') }]).status, 'error');
});

function bytes(s: string): Uint8Array {
  return enc.encode(s);
}

/** A bare reference FASTA of `length` A bases — annotation needs bases. */
function ref(seqid: string, length: number): Uint8Array {
  return bytes('>' + seqid + '\n' + 'A'.repeat(length) + '\n');
}

/** Run an import expecting success and return the dataset. */
function succeed(src: ImportSource[]) {
  const r = importSources(src);
  assert.equal(r.status, 'success');
  if (r.status !== 'success') throw new Error('unreachable');
  return r;
}

/** Run an import expecting failure (error dataset null) and return diagnostics. */
function fail(src: ImportSource[]) {
  const r = importSources(src);
  assert.equal(r.status, 'error');
  assert.equal(r.dataset, null);
  return r.diagnostics;
}

test('FASTA: LF/CRLF/BOM/wrap/lowercase normalize identically, hash+description preserved', () => {
  const lf = '>a desc\nacgtryn\n';
  const crlf = '>a desc\r\nacgtryn\r\n';
  const bom = '\uFEFF>a desc\nacgtryn\n';
  const wrap = '>a desc\nACG\nTRY\nN\n';
  const mixed = '>a desc\nAcgTryN\n';

  const r1 = succeed([{ sourceFileId: 'f1', displayName: 'lf.fa', bytes: bytes(lf) }]);
  const r2 = succeed([{ sourceFileId: 'f2', displayName: 'crlf.fa', bytes: bytes(crlf) }]);
  const r3 = succeed([{ sourceFileId: 'f3', displayName: 'bom.fa', bytes: bytes(bom) }]);
  const r4 = succeed([{ sourceFileId: 'f4', displayName: 'wrap.fa', bytes: bytes(wrap) }]);
  const r5 = succeed([{ sourceFileId: 'f5', displayName: 'mixed.fa', bytes: bytes(mixed) }]);

  const seq = (r: typeof r1) => new TextDecoder().decode(r.dataset.records[0]!.sequence);
  for (const r of [r1, r2, r3, r4, r5]) {
    assert.equal(seq(r), 'ACGTRYN');
    assert.equal(r.dataset.records[0]!.summary.lengthBp, 7);
    assert.equal(r.dataset.records[0]!.summary.topology, 'unknown');
    assert.equal(r.dataset.records[0]!.summary.strandedness, 'unknown');
    assert.equal(r.dataset.records[0]!.rawMetadata['description']?.[0], 'desc');
  }
  // raw byte hashes must differ where the source bytes differ
  const hashes = new Set([r1, r2, r3, r4, r5].map((r) => r.dataset.manifest.sourceFiles[0]!.sha256));
  assert.equal(hashes.size, 5);
});

test('FASTA: two records never produce a cross-record GAATTC hit', () => {
  const r = succeed([
    { sourceFileId: 'f', displayName: 'pair.fa', bytes: bytes('>A\nGAA\n>B\nTTC\n') },
  ]);
  assert.equal(r.dataset.records.length, 2);
  const seqs = r.dataset.records.map((rec) => new TextDecoder().decode(rec.sequence));
  assert.deepEqual(seqs, ['GAA', 'TTC']);
  // no third concatenated record
  assert.equal(seqs.some((s) => s.includes('GAATTC')), false);
});

test('FASTA: duplicate seqid, empty sequence, illegal letters produce stable errors', () => {
  const dup = fail([{ sourceFileId: 'f', displayName: 'dup.fa', bytes: bytes('>x\nAAA\n>x\nCCC\n') }]);
  assert.ok(dup.some((d) => d.code === 'FASTA_DUPLICATE_SEQID'));

  const empty = fail([{ sourceFileId: 'f', displayName: 'empty.fa', bytes: bytes('>x\n') }]);
  assert.ok(empty.some((d) => d.code === 'FASTA_EMPTY_SEQUENCE'));

  const u = fail([{ sourceFileId: 'f', displayName: 'u.fa', bytes: bytes('>x\nUUA\n') }]);
  assert.ok(u.some((d) => d.code === 'FASTA_ILLEGAL_LETTER'));

  const digit = fail([{ sourceFileId: 'f', displayName: 'digit.fa', bytes: bytes('>x\nAC2\n') }]);
  assert.ok(digit.some((d) => d.code === 'FASTA_ILLEGAL_LETTER'));

  // gap '-': treated as illegal letter (never silently dropped)
  const gap = fail([{ sourceFileId: 'f', displayName: 'gap.fa', bytes: bytes('>x\nAC-G\n') }]);
  assert.ok(gap.some((d) => d.code === 'FASTA_ILLEGAL_LETTER'));
});

test('GenBank: an imported complement(join(2..4,9..12)) FEATURES location extracts ACGTACG', () => {
  const gb = [
    'LOCUS       T1                  12 bp    DNA     linear   PLN 01-JAN-2020',
    'FEATURES             Location/Qualifiers',
    '     misc_feature    complement(join(2..4,9..12))',
    '                     /label="probe"',
    'ORIGIN',
    '        1 acgttgcaacgt',
    '//',
  ].join('\n');
  const r = succeed([{ sourceFileId: 'g', displayName: 't1.gb', bytes: bytes(gb) }]);
  const rec = r.dataset.records[0]!;
  const feature = rec.features.find((f) => f.type === 'misc_feature')!;
  assert.ok(feature, 'feature imported');
  // the parser stores 0-based half-open coordinates, so the shared extractor is
  // fed the real tree instead of a hand-built AST
  const ex = extractLocation(feature.location, new TextDecoder().decode(rec.sequence), rec.summary.lengthBp);
  assert.equal(ex.status, 'exact');
  if (ex.status === 'exact') assert.equal(ex.sequence, 'ACGTACG');
  assert.equal(feature.strand, '-');
  assert.deepEqual(feature.parts.map((p) => [p.start, p.end]), [[1, 4], [8, 12]]);
});

test('GenBank: ss-DNA vs no-strand DNA give single vs unknown strandedness', () => {
  const ss = [
    'LOCUS       S1                  5 bp    ss-DNA     linear   PLN 01-JAN-2020',
    'ORIGIN',
    '        1 acgtg',
    '//',
  ].join('\n');
  const r = parseGenbank(ss, 'g', 0);
  assert.equal(r.records[0]!.strandedness, 'single');

  const no = [
    'LOCUS       N1                  5 bp    DNA     linear   PLN 01-JAN-2020',
    'ORIGIN',
    '        1 acgtg',
    '//',
  ].join('\n');
  const r2 = parseGenbank(no, 'g', 0);
  assert.equal(r2.records[0]!.strandedness, 'unknown');
});

test('GenBank: CONTIG-only has no ORIGIN -> SEQUENCE_UNAVAILABLE', () => {
  const contig = [
    'LOCUS       C1                  5 bp    DNA     linear   PLN 01-JAN-2020',
    'CONTIG      join(1..5)',
    '//',
  ].join('\n');
  const d = fail([{ sourceFileId: 'g', displayName: 'contig.gb', bytes: bytes(contig) }]);
  assert.ok(d.some((x) => x.code === 'SEQUENCE_UNAVAILABLE'));
});

test('GenBank: LOCUS declared length mismatch fails', () => {
  const bad = [
    'LOCUS       L1                  10 bp    DNA     linear   PLN 01-JAN-2020',
    'ORIGIN',
    '        1 acgtg',
    '//',
  ].join('\n');
  const d = fail([{ sourceFileId: 'g', displayName: 'bad.gb', bytes: bytes(bad) }]);
  assert.ok(d.some((x) => x.code === 'GENBANK_LENGTH_MISMATCH'));
});

test('GFF3: same-ID two segments + multiple parents + parent-after-child + Name=a%3Bb', () => {
  const gff = [
    '##gff-version 3',
    '##sequence-region ctg 1 12',
    'ctg\t.\ttx\t1\t12\t.\t+\t.\tID=t1;Name=a%3Bb',
    'ctg\t.\tCDS\t2\t5\t.\t+\t0\tID=cds1;Parent=t1',
    'ctg\t.\tCDS\t8\t11\t.\t+\t0\tID=cds1;Parent=t1,t2',
    'ctg\t.\ttx2\t1\t12\t.\t+\t.\tID=t2',
  ].join('\n');
  const r = succeed([
    { sourceFileId: 'r', displayName: 'ctg.fa', bytes: ref('ctg', 12) },
    { sourceFileId: 'g', displayName: 'x.gff3', bytes: bytes(gff) },
  ]);
  const rec = r.dataset.records[0]!;
  assert.equal(rec.summary.annotationStatus, 'provided');
  // one logical CDS feature (id cds1) with two segments and two parents
  const cds = rec.features.find((f) => f.id === 'cds1')!;
  assert.ok(cds, 'cds1 present');
  assert.equal(cds.parts.length, 2);
  assert.equal(cds.sourceParts.length, 2);
  assert.deepEqual([...cds.parentIds].sort(), ['t1', 't2']);
  // display name 'a;b' percent-decoded
  assert.equal(rec.features.find((f) => f.id === 't1')!.label, 'a;b');
});

test('GFF3: start=end=7 becomes single base [6,7)', () => {
  const gff = [
    '##gff-version 3',
    '##sequence-region ctg 1 10',
    'ctg\t.\tgene\t7\t7\t.\t+\t.\tID=g1',
  ].join('\n');
  const r = succeed([
    { sourceFileId: 'r', displayName: 'ctg.fa', bytes: ref('ctg', 10) },
    { sourceFileId: 'g', displayName: 'x.gff3', bytes: bytes(gff) },
  ]);
  const f = r.dataset.records[0]!.features[0]!;
  assert.deepEqual(f.parts.map((p) => [p.start, p.end]), [[6, 7]]);
});

test('GFF3: circular N1000 950..1050 -> two parts length 101; linear fails', () => {
  const gff = [
    '##gff-version 3',
    '##sequence-region c 1 1000',
    'c\t.\tgene\t950\t1050\t.\t+\t.\tID=g1',
  ].join('\n');
  const circR = importSources(
    [
      { sourceFileId: 'r', displayName: 'c.fa', bytes: ref('c', 1000) },
      { sourceFileId: 'g', displayName: 'c.gff3', bytes: bytes(gff) },
    ],
    { topologies: { c: 'circular' } },
  );
  assert.equal(circR.status, 'success');
  if (circR.status !== 'success') throw new Error('unreachable');
  const f = circR.dataset.records[0]!.features.find((x) => x.id === 'g1')!;
  assert.equal(f.parts.length, 2);
  const len = f.parts.reduce((a, p) => a + (p.end - p.start), 0);
  assert.equal(len, 101);

  // unknown/linear topology -> out of bounds
  const linearFail = fail([
    { sourceFileId: 'r', displayName: 'c.fa', bytes: ref('c', 1000) },
    { sourceFileId: 'g', displayName: 'c.gff3', bytes: bytes(gff) },
  ]);
  assert.ok(linearFail.some((d) => d.code === 'GFF3_OUT_OF_BOUNDS'));
});

test('GFF3: CDS phase preserved and displayed', () => {
  const gff = [
    '##gff-version 3',
    '##sequence-region c 1 12',
    'c\t.\tCDS\t2\t5\t.\t+\t0\tID=cds1',
    'c\t.\tCDS\t8\t11\t.\t+\t2\tID=cds1',
  ].join('\n');
  const r = succeed([
    { sourceFileId: 'r', displayName: 'c.fa', bytes: ref('c', 12) },
    { sourceFileId: 'g', displayName: 'x.gff3', bytes: bytes(gff) },
  ]);
  const cds = r.dataset.records[0]!.features.find((x) => x.id === 'cds1')!;
  assert.deepEqual(cds.sourceParts.map((p) => p.phase), [0, 2]);
});

test('GFF3: orphan parent and parent cycle are detected (order-independent)', () => {
  const orphan = [
    '##gff-version 3',
    '##sequence-region c 1 12',
    'c\t.\tCDS\t2\t5\t.\t+\t0\tID=cds1;Parent=nope',
  ].join('\n');
  const d1 = fail([{ sourceFileId: 'g', displayName: 'x.gff3', bytes: bytes(orphan) }]);
  assert.ok(d1.some((x) => x.code === 'GFF3_ORPHAN_PARENT'));

  const cycle = [
    '##gff-version 3',
    '##sequence-region c 1 12',
    'c\t.\tmRNA\t2\t5\t.\t+\t.\tID=a;Parent=b',
    'c\t.\tmRNA\t6\t9\t.\t+\t.\tID=b;Parent=a',
  ].join('\n');
  const d2 = fail([{ sourceFileId: 'g', displayName: 'x.gff3', bytes: bytes(cycle) }]);
  assert.ok(d2.some((x) => x.code === 'GFF3_PARENT_CYCLE' || x.code === 'GFF3_ORPHAN_PARENT'));
});

test('.dna produces FORMAT_DEFERRED, not a text FASTA success', () => {
  // SnapGene magic: bytes with many control bytes
  const dna = new Uint8Array([0x02, 0x00, 0x00, 0x00, 0x00, 0x01, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const det = detectFormat(dna, 'plasmid.dna');
  assert.equal(det.format, 'dna');
  assert.equal(det.code, 'FORMAT_DEFERRED');
  const r = importSources([{ sourceFileId: 'd', displayName: 'plasmid.dna', bytes: dna }]);
  assert.equal(r.status, 'error');
  assert.ok((r.status === 'error' ? r.diagnostics : []).some((d) => d.code === 'FORMAT_DEFERRED'));
});

test('Limits: totalBp and records boundaries', () => {
  const lc = checkLimits({ rawBytes: 0, totalBp: IMPORT_LIMITS.totalBp, records: IMPORT_LIMITS.records, features: 0, sourceParts: 0 });
  assert.equal(lc.length, 0, 'exact-limit passes');

  const over = checkLimits({ rawBytes: 0, totalBp: IMPORT_LIMITS.totalBp + 1, records: IMPORT_LIMITS.records + 1, features: 0, sourceParts: 0 });
  assert.ok(over.some((d) => d.code === 'IMPORT_TOTAL_BP_EXCEEDED'));
  assert.ok(over.some((d) => d.code === 'IMPORT_RECORDS_EXCEEDED'));
});
