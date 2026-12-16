import { test } from 'vitest';
import assert from 'node:assert/strict';
import { extractLocation } from '../src/location.ts';
import type { LocationNode } from '../src/types.ts';

const REF = 'ACGTTGCAACGT'; // length 12
const N = 12;

test('C04: complement(join(2..4,9..12)) = ACGTACG (no surrounding interval)', () => {
  const join: LocationNode = {
    kind: 'join',
    children: [
      { kind: 'range', start: 1, end: 4, startFuzz: 'exact', endFuzz: 'exact' }, // external 2..4
      { kind: 'range', start: 8, end: 12, startFuzz: 'exact', endFuzz: 'exact' }, // external 9..12
    ],
  };
  const complement: LocationNode = { kind: 'complement', child: join };
  const r = extractLocation(complement, REF, N);
  assert.equal(r.status, 'exact');
  if (r.status === 'exact') {
    assert.equal(r.sequence, 'ACGTACG');
  }
});

test('C04/10.2 sibling: join(complement(2..4),complement(9..12)) = ACGACGT, NOT ACGTACG', () => {
  // scientific-contract.md:265 — both expressions are legal and must differ.
  const complement = (start: number, end: number): LocationNode => ({
    kind: 'complement',
    child: { kind: 'range', start, end, startFuzz: 'exact', endFuzz: 'exact' },
  });
  const join: LocationNode = {
    kind: 'join',
    children: [complement(1, 4), complement(8, 12)], // external 2..4 and 9..12
  };
  const r = extractLocation(join, REF, N);
  assert.equal(r.status, 'exact');
  if (r.status === 'exact') {
    assert.equal(r.sequence, 'ACGACGT'); // RC(CGT)+RC(ACGT)
    assert.notEqual(r.sequence, 'ACGTACG');
  }
});

test('simple range extraction matches slice', () => {
  const r = extractLocation(
    { kind: 'range', start: 3, end: 7, startFuzz: 'exact', endFuzz: 'exact' },
    REF,
    N,
  );
  assert.equal(r.status, 'exact');
  if (r.status === 'exact') assert.equal(r.sequence, REF.slice(3, 7));
});

test('join concatenates children in biological (tree) order', () => {
  const join: LocationNode = {
    kind: 'join',
    children: [
      { kind: 'range', start: 0, end: 2, startFuzz: 'exact', endFuzz: 'exact' },
      { kind: 'range', start: 5, end: 7, startFuzz: 'exact', endFuzz: 'exact' },
    ],
  };
  const r = extractLocation(join, REF, N);
  assert.equal(r.status, 'exact');
  if (r.status === 'exact') assert.equal(r.sequence, 'AC' + 'GC');
});

test('order is not spliceable -> unavailable', () => {
  const node: LocationNode = {
    kind: 'order',
    children: [
      { kind: 'range', start: 0, end: 2, startFuzz: 'exact', endFuzz: 'exact' },
      { kind: 'range', start: 8, end: 10, startFuzz: 'exact', endFuzz: 'exact' },
    ],
  };
  const r = extractLocation(node, REF, N);
  assert.equal(r.status, 'unavailable');
  if (r.status === 'unavailable') assert.equal(r.reasonCode, 'ORDER_NOT_SPLICEABLE');
});

test('remote is not extracted locally -> unavailable', () => {
  const node: LocationNode = { kind: 'remote', accession: 'AC_000123', child: null };
  const r = extractLocation(node, REF, N);
  assert.equal(r.status, 'unavailable');
  if (r.status === 'unavailable') assert.equal(r.reasonCode, 'REMOTE_NOT_EXTRACTABLE');
});

test('unsupported stays unavailable with reason', () => {
  const node: LocationNode = { kind: 'unsupported', raw: 'some-expr', reasonCode: 'UNPARSED_SYNTAX' };
  const r = extractLocation(node, REF, N);
  assert.equal(r.status, 'unavailable');
  if (r.status === 'unavailable') assert.equal(r.reasonCode, 'UNSUPPORTED_LOCATION');
});

test('between (cut boundary) is not an extractable base interval -> unavailable', () => {
  const node: LocationNode = { kind: 'between', boundary: 123, raw: '123^124' };
  const r = extractLocation(node, REF, N);
  assert.equal(r.status, 'unavailable');
});

test('fuzzy-exactness-required -> unavailable', () => {
  const node: LocationNode = {
    kind: 'range',
    start: 0,
    end: 4,
    startFuzz: 'before',
    endFuzz: 'exact',
  };
  const r = extractLocation(node, REF, N);
  assert.equal(r.status, 'unavailable');
  if (r.status === 'unavailable') assert.equal(r.reasonCode, 'FUZZY_EXACTNESS_REQUIRED');
});
