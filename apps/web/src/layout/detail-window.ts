/**
 * Detail-window width for the current viewport.
 *
 * `docs/interface-contracts.md` §ViewState and `docs/visual-spec.md` §2.4 fix
 * one formula:
 *
 *   auto: min(N, 112, max(8, round(56 * (W/H) / (16/9))))
 *   fixed: the setting's detailWindowBp, clamped to 8..112
 *
 * An explicit value (a harness/settings override) wins over auto, and the
 * result is always clamped to the record's real length so a short molecule is
 * never padded with invented rungs.
 */
import type { Layout } from './layout.ts';

export const DETAIL_BASE_BP = 56;
export const DETAIL_MIN_BP = 8;
export const DETAIL_MAX_BP = 112;

const DESIGN_ASPECT = 16 / 9;

/** Auto value for a CSS viewport, before the record-length clamp. */
export function autoDetailWindowBp(viewportWidth: number, viewportHeight: number): number {
  if (!(viewportWidth > 0) || !(viewportHeight > 0)) return DETAIL_BASE_BP;
  const scaled = Math.round((DETAIL_BASE_BP * (viewportWidth / viewportHeight)) / DESIGN_ASPECT);
  return Math.min(DETAIL_MAX_BP, Math.max(DETAIL_MIN_BP, scaled));
}

export interface DetailWindowInput {
  /** Explicit override (settings/harness); wins over the sizing mode. */
  explicitBp?: number | null;
  mode?: 'auto' | 'fixed';
  /** Setting used when `mode` is fixed. */
  fixedBp?: number;
  /** Real length of the current record; the window never exceeds it. */
  recordLengthBp?: number;
}

export function detailWindowBpFor(layout: Layout, input: DetailWindowInput = {}): number {
  const recordLength = input.recordLengthBp ?? Number.POSITIVE_INFINITY;
  const clampedRecord = Number.isFinite(recordLength) ? Math.max(1, Math.floor(recordLength)) : null;
  // A record shorter than the minimum shows its whole length, never 8 rungs.
  if (clampedRecord !== null && clampedRecord < DETAIL_MIN_BP) return clampedRecord;

  let bp: number;
  if (input.explicitBp != null && Number.isFinite(input.explicitBp)) bp = input.explicitBp;
  else if (input.mode === 'fixed') bp = input.fixedBp ?? DETAIL_BASE_BP;
  else bp = autoDetailWindowBp(layout.width, layout.height);

  bp = Math.min(DETAIL_MAX_BP, Math.max(DETAIL_MIN_BP, Math.round(bp)));
  return clampedRecord === null ? bp : Math.min(bp, clampedRecord);
}
