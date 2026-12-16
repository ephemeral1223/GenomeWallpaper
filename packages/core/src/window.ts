/**
 * Topology-aware sequence windows expressed as `start + length`.
 *
 * Per `docs/scientific-contract.md` §3.2 and §5.1:
 *   - circular windows cover at most N bases, each base at most once; across
 *     the origin they split into at most two intervals.
 *   - a circular window of length N covers each base exactly once (never
 *     "crosses the origin twice" for 20+).
 *   - linear/unknown windows never join ends; an out-of-bounds window is
 *     reported explicitly and never silently becomes two circular segments.
 *   - an over-length circular window is reported as a diagnostic; the pure
 *     function never silently clamps or changes the caller's meaning (a caller
 *     may explicitly clamp — that is its own decision).
 */

import type { Topology, Interval } from './types.ts';
import { InputError } from './errors.ts';

export function windowIntervals(
  start: number,
  length: number,
  lengthBp: number,
  topology: Topology,
): Interval[] {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || !Number.isSafeInteger(lengthBp)) {
    throw new InputError('SAFE_INTEGER_EXCEEDED', 'window args must be safe integers');
  }
  if (length < 0) {
    throw new InputError('NEGATIVE_LENGTH', 'window length must be >= 0');
  }
  if (lengthBp < 0) {
    throw new InputError('INVALID_RANGE', 'lengthBp must be >= 0');
  }
  if (length === 0) {
    return [];
  }
  const N = lengthBp;

  if (topology === 'circular') {
    if (length > N) {
      throw new InputError(
        'CIRCULAR_WINDOW_EXCEEDS_LENGTH',
        `circular window length ${length} exceeds record length ${N}; caller may explicitly clamp`,
        { details: { length: String(length), lengthBp: String(N) } },
      );
    }
    if (start < 0 || start >= N) {
      throw new InputError(
        'OUT_OF_BOUNDS',
        `circular window start ${start} must be in [0,${N})`,
        { details: { start: String(start), lengthBp: String(N) } },
      );
    }
    const end = start + length;
    if (end <= N) {
      return [{ start, end }];
    }
    return [
      { start, end: N },
      { start: 0, end: end - N },
    ];
  }

  // linear / unknown
  if (start < 0 || start > N) {
    throw new InputError('OUT_OF_BOUNDS', `window start ${start} must be in [0,${N}]`, {
      details: { start: String(start), lengthBp: String(N) },
    });
  }
  const end = start + length;
  if (end > N) {
    throw new InputError(
      'OUT_OF_BOUNDS',
      `linear/unknown window [${start},${end}) exceeds record length ${N}; never joins ends`,
      { details: { start: String(start), end: String(end), lengthBp: String(N) } },
    );
  }
  return [{ start, end }];
}

/**
 * Extract the concatenated bases for a window (each base exactly once).
 * `reference` is an already-validated, normalized (uppercase) sequence of
 * `lengthBp` bases.
 */
export function extractWindow(
  reference: string,
  start: number,
  length: number,
  lengthBp: number,
  topology: Topology,
): string {
  if (reference.length !== lengthBp) {
    throw new InputError(
      'INVALID_RANGE',
      `reference length ${reference.length} does not match lengthBp ${lengthBp}`,
    );
  }
  const intervals = windowIntervals(start, length, lengthBp, topology);
  let out = '';
  for (const iv of intervals) {
    out += reference.slice(iv.start, iv.end);
  }
  return out;
}

/**
 * Start coordinate of a window centred on `focusBp`.
 *
 * Circular records wrap; linear/unknown records are clamped inside the record
 * so a focus near either end still yields a full-length window. This is the
 * single source of truth for the HUD detail window and the worker snapshot.
 */
export function windowStart(
  focusBp: number,
  windowBp: number,
  lengthBp: number,
  topology: Topology,
): number {
  if (!Number.isSafeInteger(focusBp) || !Number.isSafeInteger(windowBp) || !Number.isSafeInteger(lengthBp)) {
    throw new InputError('SAFE_INTEGER_EXCEEDED', 'window args must be safe integers');
  }
  if (windowBp < 0) throw new InputError('NEGATIVE_LENGTH', 'window length must be >= 0');
  if (lengthBp <= 0) return 0;
  const window = Math.min(windowBp, lengthBp);
  const focus = topology === 'circular'
    ? ((focusBp % lengthBp) + lengthBp) % lengthBp
    : Math.max(0, Math.min(focusBp, lengthBp - 1));
  // A window covering the whole circular record has no meaningful offset: it
  // starts at the focus so the caller keeps its orientation.
  if (topology === 'circular' && window === lengthBp) return focus;
  const raw = focus - Math.floor((window - 1) / 2);
  if (topology === 'circular') return ((raw % lengthBp) + lengthBp) % lengthBp;
  return Math.max(0, Math.min(raw, lengthBp - window));
}
