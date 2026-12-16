/**
 * IUPAC DNA alphabet: canonical letters, complement table and 4-bit subset
 * masks. Per `docs/scientific-contract.md` §3.3:
 *
 *   - Valid DNA letters: `ACGTRYSWKMBDHVN`.
 *   - complement mapping must be complete: A↔T, C↔G, R↔Y, K↔M, B↔V, D↔H,
 *     S↔S, W↔W, N↔N.
 *   - reverse complement is *reverse then complement*.
 *   - Ambiguous symbols are preserved as ambiguous (never randomly expanded
 *     into a definite base).
 *   - Lowercase is normalized to uppercase for computation; illegal characters
 *     (RNA `U`, protein letters, digits, `-`, `?`, etc.) are rejected with a
 *     stable diagnostic — never silently converted to DNA.
 */

import { InputError } from './errors.ts';

/** 4-bit subset masks: bit0=A, bit1=C, bit2=G, bit3=T. */
export const IUPAC_MASK: Readonly<Record<string, number>> = Object.freeze({
  A: 0b0001,
  C: 0b0010,
  G: 0b0100,
  T: 0b1000,
  R: 0b0101, // A or G
  Y: 0b1010, // C or T
  S: 0b0110, // G or C
  W: 0b1001, // A or T
  K: 0b1100, // G or T
  M: 0b0011, // A or C
  B: 0b1110, // C or G or T (not A)
  D: 0b1101, // A or G or T (not C)
  H: 0b1011, // A or C or T (not G)
  V: 0b0111, // A or C or G (not T)
  N: 0b1111, // any
});

/** Full complement table (IUPAC, including ambiguous). */
export const COMPLEMENT: Readonly<Record<string, string>> = Object.freeze({
  A: 'T',
  C: 'G',
  G: 'C',
  T: 'A',
  R: 'Y',
  Y: 'R',
  S: 'S',
  W: 'W',
  K: 'M',
  M: 'K',
  B: 'V',
  V: 'B',
  D: 'H',
  H: 'D',
  N: 'N',
});

/** Canonical letters (unambiguous): A, C, G, T. */
export const CANONICAL_LETTERS: readonly string[] = Object.freeze([
  'A',
  'C',
  'G',
  'T',
]);

const VALID_LETTERS = new Set(Object.keys(IUPAC_MASK));

export function isDnaLetter(char: string): boolean {
  return VALID_LETTERS.has(char.toUpperCase());
}

/**
 * Validate a sequence. Returns `{ ok: true }` when every character is a valid
 * IUPAC DNA letter; otherwise returns `{ ok: false, position, index, char }` for
 * the first illegal character, without random replacement.
 *
 * Both conventions are reported so no caller has to guess: `position` is
 * 1-based (what the UI shows), `index` is 0-based (what a string offset uses).
 */
export function validateSequence(sequence: string): {
  ok: boolean;
  position?: number;
  index?: number;
  char?: string;
} {
  for (let i = 0; i < sequence.length; i++) {
    const ch = sequence[i]!;
    if (!isDnaLetter(ch)) {
      return { ok: false, position: i + 1, index: i, char: ch };
    }
  }
  return { ok: true };
}

/** Normalize a sequence to uppercase. Caller should have validated already. */
export function normalizeSequence(sequence: string): string {
  return sequence.toUpperCase();
}

/**
 * Complement a single letter, or throw an InputError with a stable
 * `ILLEGAL_BASE` code (no silent conversion).
 */
export function complementChar(char: string, position?: number): string {
  const upper = char.toUpperCase();
  const comp = COMPLEMENT[upper];
  if (comp === undefined) {
    throw new InputError('ILLEGAL_BASE', `cannot complement non-DNA letter '${char}'`, {
      position,
      char,
    });
  }
  return comp;
}

/**
 * Reverse complement of a sequence: reverse, then complement.
 * Preserves ambiguous letters. Lowers nothing (input is normalized).
 * Returns uppercase output.
 */
export function reverseComplement(sequence: string): string {
  const upper = normalizeSequence(sequence);
  let out = '';
  for (let i = upper.length - 1; i >= 0; i--) {
    out += complementChar(upper[i]!, undefined);
  }
  return out;
}

/**
 * Reverse complement with explicit validation. Throws a stable `ILLEGAL_BASE`
 * diagnostic on the first illegal character (1-based) instead of silently
 * repairing it. Uppercase output.
 */
export function reverseComplementValidated(sequence: string): string {
  const upper = normalizeSequence(sequence);
  const bad = validateSequence(upper);
  if (!bad.ok) {
    throw new InputError('ILLEGAL_BASE', `illegal DNA letter '${bad.char}' at position ${bad.position}`, {
      position: bad.position,
      char: bad.char,
    });
  }
  let out = '';
  for (let i = upper.length - 1; i >= 0; i--) {
    out += COMPLEMENT[upper[i]!]!;
  }
  return out;
}
