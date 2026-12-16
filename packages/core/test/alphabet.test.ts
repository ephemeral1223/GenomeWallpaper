import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  COMPLEMENT,
  IUPAC_MASK,
  reverseComplement,
  reverseComplementValidated,
  validateSequence,
  isDnaLetter,
  normalizeSequence,
} from '../src/alphabet.ts';
import { InputError } from '../src/errors.ts';

test('reverseComplement golden C02: ACGTRYN -> NRYACGT', () => {
  assert.equal(reverseComplement('ACGTRYN'), 'NRYACGT');
});

test('complement table is complete and involutive for every IUPAC letter', () => {
  const letters = 'ACGTRYSWKMBDHVN';
  for (const ch of letters) {
    assert.ok(COMPLEMENT[ch], `missing complement for ${ch}`);
    assert.equal(COMPLEMENT[COMPLEMENT[ch]!]!, ch, `complement not involutive for ${ch}`);
  }
  assert.deepEqual(COMPLEMENT['A'], 'T');
  assert.deepEqual(COMPLEMENT['C'], 'G');
  assert.deepEqual(COMPLEMENT['R'], 'Y');
  assert.deepEqual(COMPLEMENT['K'], 'M');
  assert.deepEqual(COMPLEMENT['B'], 'V');
  assert.deepEqual(COMPLEMENT['D'], 'H');
  assert.deepEqual(COMPLEMENT['S'], 'S');
  assert.deepEqual(COMPLEMENT['W'], 'W');
  assert.deepEqual(COMPLEMENT['N'], 'N');
});

test('IUPAC masks: canonical single-bit, ambiguous unions', () => {
  assert.equal(IUPAC_MASK['A'], 0b0001);
  assert.equal(IUPAC_MASK['T'], 0b1000);
  assert.equal(IUPAC_MASK['R'], 0b0101); // A or G
  assert.equal(IUPAC_MASK['Y'], 0b1010); // C or T
  assert.equal(IUPAC_MASK['S'], 0b0110);
  assert.equal(IUPAC_MASK['W'], 0b1001);
  assert.equal(IUPAC_MASK['K'], 0b1100);
  assert.equal(IUPAC_MASK['M'], 0b0011);
  assert.equal(IUPAC_MASK['B'], 0b1110);
  assert.equal(IUPAC_MASK['D'], 0b1101);
  assert.equal(IUPAC_MASK['H'], 0b1011);
  assert.equal(IUPAC_MASK['V'], 0b0111);
  assert.equal(IUPAC_MASK['N'], 0b1111);
});

test('reverse complement twice returns the normalized original (every IUPAC char + mixed strings)', () => {
  const single = 'ACGTRYSWKMBDHVN';
  for (const ch of single) {
    assert.equal(reverseComplement(reverseComplement(ch)), ch);
  }
  for (const s of ['A', 'ACGTRYN', 'nnnn', 'gattaca', 'RYSWKMBDHVN', 'ACGTTGCAACGT']) {
    const norm = normalizeSequence(s);
    assert.equal(reverseComplement(reverseComplement(s)), norm, `RC^2 != norm for ${s}`);
  }
});

test('lowercase normalizes to uppercase but RC is deterministic', () => {
  assert.equal(reverseComplement('acgtryn'), 'NRYACGT');
  assert.equal(reverseComplement('AcGt'), reverseComplement('ACGT'));
  assert.equal(reverseComplement('ACGT'), 'ACGT');
  assert.equal(reverseComplement('gattaca'), 'TGTAATC');
});

test('validateSequence reports first illegal char position, no silent replacement', () => {
  assert.deepEqual(validateSequence('ACGTRYN'), { ok: true });
  const r = validateSequence('ACGU');
  assert.equal(r.ok, false);
  assert.equal(r.position, 4);
  assert.equal(r.index, 3);
  assert.equal(r.char, 'U');
  // task fixture E01-letter: 'ACU' reports the illegal character at 0-based index 2
  const acu = validateSequence('ACU');
  assert.equal(acu.ok, false);
  assert.equal(acu.index, 2);
  assert.equal(acu.position, 3);
});

test('RNA U / protein / gap / digit are not silently converted to DNA', () => {
  // U at position 2 is the first illegal char in 'AGUCC'
  const r = validateSequence('AGUCC');
  assert.equal(r.ok, false);
  assert.equal(r.position, 3);
  assert.equal(r.char, 'U');
  // reverseComplementValidated throws a stable ILLEGAL_BASE InputError
  assert.throws(() => reverseComplementValidated('AGUCC'), (err: unknown) => {
    return err instanceof InputError && err.code === 'ILLEGAL_BASE' && err.position === 3;
  });
  // gap '-' and digit '5' are illegal too
  assert.equal(isDnaLetter('A'), true);
  assert.equal(isDnaLetter('-'), false);
  assert.equal(isDnaLetter('5'), false);
  assert.equal(isDnaLetter('U'), false);
});

test('reverseComplementValidated passes on valid sequences', () => {
  assert.equal(reverseComplementValidated('ACGTRYN'), 'NRYACGT');
});
