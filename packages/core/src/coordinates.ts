/**
 * Coordinate primitives: safe-integer validation, the external 1-based
 * inclusive ↔ internal 0-based half-open roundtrip, interval geometry and the
 * independent "biological cut boundary" semantics.
 *
 * Per `docs/scientific-contract.md` §3:
 *   - external `s..e` is 1-based both-inclusive → internal `[s-1,e)`.
 *     External single-base `s..s` maps to the non-empty internal `[s-1,s)`.
 *   - A cut boundary is a *boundary* (0 = before first base, N = after last
 *     base) and is NOT a base index.
 *   - A circular boundary at N is the same position as 0 and normalizes to 0;
 *     linear/unknown keeps N as a real trailing boundary.
 */

import type { Topology, Interval } from './types.ts';
import { InputError } from './errors.ts';

/** Internal 0-based half-open interval validation: 0<=start<end. */
function assertInternalInterval(start: number, end: number, maxEnd?: number): void {
  const N = maxEnd ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new InputError('SAFE_INTEGER_EXCEEDED', 'interval bounds must be finite safe integers');
  }
  if (start < 0) {
    throw new InputError('INVALID_RANGE', `start must not be negative (got ${start})`);
  }
  if (end < start) {
    throw new InputError('INVALID_RANGE', 'end must be >= start');
  }
  if (end === start) {
    throw new InputError('INVALID_RANGE', 'a normal half-open interval must be non-empty (start < end)');
  }
  if (end > N) {
    throw new InputError('OUT_OF_BOUNDS', `end ${end} exceeds maximum ${N}`);
  }
}

/** External 1-based inclusive validation: start>=1, start<=end, safe ints. */
function assertExternalInterval(start1: number, end1: number): void {
  if (!Number.isSafeInteger(start1) || !Number.isSafeInteger(end1)) {
    throw new InputError('SAFE_INTEGER_EXCEEDED', 'external bounds must be finite safe integers');
  }
  if (start1 < 1) {
    throw new InputError('INVALID_RANGE', `external start must be >= 1 (got ${start1})`);
  }
  if (end1 < start1) {
    throw new InputError('INVALID_RANGE', 'external end must be >= start');
  }
}

/** Internal 0-based half-open `[s,e)` → external 1-based `s+1..e`. */
export function internalToExternal(start: number, end: number): { start: number; end: number } {
  assertInternalInterval(start, end);
  return { start: start + 1, end };
}

/** External 1-based inclusive `start..end` → internal `[start-1,end)`. */
export function externalToInternal(start1: number, end1: number): { start: number; end: number } {
  assertExternalInterval(start1, end1);
  // external single-base s..s -> [s-1,s) non-empty
  if (end1 === start1) {
    return { start: start1 - 1, end: start1 };
  }
  return { start: start1 - 1, end: end1 };
}

/** External roundtrip: external -> internal -> external must be identical. */
export function externalRoundtrip(start1: number, end1: number): { start: number; end: number } {
  const inner = externalToInternal(start1, end1);
  return internalToExternal(inner.start, inner.end);
}

export function intervalLength(interval: Interval): number {
  assertInternalInterval(interval.start, interval.end);
  return interval.end - interval.start;
}

export function intervalEquals(a: Interval, b: Interval): boolean {
  return a.start === b.start && a.end === b.end;
}

/** Non-empty intersection of two half-open intervals, or null. */
export function intervalIntersection(a: Interval, b: Interval): Interval | null {
  assertInternalInterval(a.start, a.end);
  assertInternalInterval(b.start, b.end);
  const lo = Math.max(a.start, b.start);
  const hi = Math.min(a.end, b.end);
  if (lo >= hi) return null;
  return { start: lo, end: hi };
}

/** `a` wholly contains `b` (a.start<=b.start && b.end<=a.end). */
export function intervalContains(a: Interval, b: Interval): boolean {
  assertInternalInterval(a.start, a.end);
  assertInternalInterval(b.start, b.end);
  return a.start <= b.start && b.end <= a.end;
}

/**
 * Clip an interval into `[0,N]`. Accepts any safe-integer bounds (including
 * negatives or those beyond N) and clamps them; it does not enforce a non-empty
 * half-open invariant because the caller may be clipping raw coordinates.
 */
export function clipInterval(interval: Interval, lengthBp: number): Interval {
  if (!Number.isSafeInteger(interval.start) || !Number.isSafeInteger(interval.end) || !Number.isSafeInteger(lengthBp)) {
    throw new InputError('SAFE_INTEGER_EXCEEDED', 'clip bounds must be finite safe integers');
  }
  if (lengthBp < 0) {
    throw new InputError('INVALID_RANGE', 'lengthBp must be >= 0');
  }
  const start = Math.max(0, Math.min(interval.start, lengthBp));
  const end = Math.max(0, Math.min(interval.end, lengthBp));
  return end < start ? { start, end: start } : { start, end };
}

/**
 * Normalize a biological cut boundary for a topology.
 *   - boundary must be a safe integer in `[0, N]`.
 *   - circular: boundary === N normalizes to 0 (same physical position).
 *   - linear/unknown: N is kept as the real trailing boundary.
 */
export function normalizeCutBoundary(
  boundary: number,
  lengthBp: number,
  topology: Topology,
): number {
  if (!Number.isSafeInteger(boundary) || boundary < 0 || boundary > lengthBp) {
    throw new InputError('INVALID_CUT_BOUNDARY', `cut boundary must be an integer in [0,${lengthBp}]`, {
      details: { boundary: String(boundary), lengthBp: String(lengthBp) },
    });
  }
  if (topology === 'circular' && boundary === lengthBp) {
    return 0;
  }
  return boundary;
}

/**
 * A cut boundary is a *boundary*, not a base index. This helper makes the
 * distinction explicit: it never derives a one-base interval from a cut pair.
 * `123^124` (boundaries) must never be treated as the one-base interval
 * `[122,123)`.
 */
export function cutBoundariesToInterval(
  boundaryA: number,
  boundaryB: number,
  lengthBp: number,
  topology: Topology,
): Interval {
  const a = normalizeCutBoundary(boundaryA, lengthBp, topology);
  const b = normalizeCutBoundary(boundaryB, lengthBp, topology);
  return { start: a, end: b };
}
