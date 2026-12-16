#!/usr/bin/env node
/**
 * Re-runs the S01/S04 counterexamples from
 * reports/review-00-05-2026-11-01/science.md against the production entry
 * (importSources), so the batch return carries observed values instead of a
 * restated claim. Prints one line per case; exits 1 if any case disagrees with
 * the documented expectation.
 */
import { importSources } from '../.tools/core-js/src/index.js';

const enc = (text) => new TextEncoder().encode(text);
const src = (id, name, text, format) => ({ sourceFileId: id, displayName: name, bytes: enc(text), format });

let failures = 0;
let cases = 0;
function check(id, expected, observed) {
  cases += 1;
  const ok = expected(observed);
  if (!ok) failures += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + id + ' ' + JSON.stringify(observed));
}

function describe(result) {
  const dataset = result.dataset;
  const record = dataset?.manifest.records[0] ?? null;
  return {
    status: result.status,
    codes: result.diagnostics.map((d) => d.code).sort(),
    records: dataset?.manifest.records.length ?? 0,
    lengthBp: record?.lengthBp ?? null,
    features: record?.featureCount ?? null,
    annotationStatus: record?.annotationStatus ?? null,
  };
}

const ok = (r) => r.status === 'error' && r.records === 0;

// S01-1 GFF3 declares 4 bp but embeds an illegal IUPAC letter.
check('S01-1-illegal-embedded-base', ok, describe(importSources([src('a', 'a.gff3',
  '##gff-version 3\n##sequence-region r 1 4\nr\tx\tgene\t1\t4\t.\t+\t.\tID=g\n##FASTA\n>r\nAC-U\n', 'gff3')])));

// S01-2 GFF3 declares 4 bp, embeds 2, and carries a feature beyond the reference.
check('S01-2-length-mismatch', ok, describe(importSources([src('a', 'a.gff3',
  '##gff-version 3\n##sequence-region r 1 4\nr\tx\tgene\t1\t4\t.\t+\t.\tID=g\n##FASTA\n>r\nAC\n', 'gff3')])));

// S01-3 annotation with no reference sequence at all.
check('S01-3-missing-reference', ok, describe(importSources([src('a', 'a.gff3',
  '##gff-version 3\n##sequence-region r 1 4\nr\tx\tgene\t1\t4\t.\t+\t.\tID=g\n', 'gff3')])));

// S01-4 two FASTA sources claim the same seqid with different bases.
check('S01-4-duplicate-seqid', ok, describe(importSources([
  src('a', 'a.fasta', '>r\nACGT\n', 'fasta'),
  src('b', 'b.fasta', '>r\nTTTT\n', 'fasta'),
])));

// S01-5 an RNA molecule must not be relabelled DNA.
check('S01-5-rna-record', ok, describe(importSources([src('a', 'a.gb',
  'LOCUS       RNAREC                   4 bp    RNA     linear   UNA 01-JAN-2000\nDEFINITION  rna.\nORIGIN\n        1 acgt\n//\n', 'genbank')])));

// S01-6 pairing order must not change the outcome.
const fasta = src('a', 'a.fasta', '>r\nACGT\n', 'fasta');
const gff = src('b', 'b.gff3', '##gff-version 3\n##sequence-region r 1 4\nr\tx\tgene\t1\t4\t.\t+\t.\tID=g\n', 'gff3');
const forward = describe(importSources([fasta, gff]));
const backward = describe(importSources([gff, fasta]));
check('S01-6-order-independent', () => JSON.stringify(forward) === JSON.stringify(backward), { forward, backward });

// S04-a the same bytes under two topologies must produce two revisions.
const genome = '>r\nACGTACGTAC\n';
const linear = importSources([src('a', 'a.fasta', genome, 'fasta')], { topologies: { r: 'linear' } });
const circular = importSources([src('a', 'a.fasta', genome, 'fasta')], { topologies: { r: 'circular' } });
check('S04-a-topology-changes-revision',
  (o) => o.linear !== o.circular && o.circularSource === 'userOverride',
  {
    linear: linear.dataset?.manifest.datasetRevision ?? null,
    circular: circular.dataset?.manifest.datasetRevision ?? null,
    circularSource: circular.dataset?.manifest.records[0]?.topologySource ?? null,
  });

// S04-b a percent-encoded comma belongs to the value, not the attribute list.
const named = importSources([src('a', 'a.gff3',
  '##gff-version 3\n##sequence-region r 1 4\nr\tx\tgene\t1\t4\t.\t+\t.\tID=g;Name=a%2Cb+c\n##FASTA\n>r\nACGT\n', 'gff3')]);
check('S04-b-percent-comma',
  (o) => o.label === 'a,b+c',
  { label: named.dataset?.records[0] ? named.dataset.records[0].features[0]?.label ?? null : null, status: named.status });

// S04-c a legal parent graph that contains a cycle must be rejected, not half-walked.
check('S04-c-parent-cycle', ok, describe(importSources([
  src('a', 'a.gff3', '##gff-version 3\n##sequence-region r 1 9\nr\tx\tgene\t1\t3\t.\t+\t.\tID=a;Parent=c,b\nr\tx\tgene\t4\t6\t.\t+\t.\tID=b;Parent=a\nr\tx\tgene\t7\t9\t.\t+\t.\tID=c\n', 'gff3'),
  src('b', 'b.fasta', '>r\nACGTACGTA\n', 'fasta'),
])));

console.log('science-cases ' + (cases - failures) + '/' + cases + (failures === 0 ? ' PASS' : ' FAIL'));
process.exit(failures === 0 ? 0 : 1);
