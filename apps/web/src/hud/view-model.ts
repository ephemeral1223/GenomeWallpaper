/**
 * Pure view helpers for the HUD (task 05).
 *
 * They turn an already-computed `HudModel` (which owns every scientific value)
 * into geometry and text: no statistics, no coordinate arithmetic beyond
 * mapping an interval onto a window width. Kept DOM-free so the layout maths is
 * unit-tested in node.
 */
import { letterPercents, type BinPoint, type HudModel } from '../data/hud-model.ts';

export interface MetricColumn {
  key: string;
  label: string;
  /** GLOBAL scope value (whole record). */
  global: string;
  /** CONTEXT scope value (2048 bp neighbourhood). */
  context: string;
  hint: string;
}

function pct(value: number | null, digits = 1): string {
  return value === null ? 'n/a' : `${value.toFixed(digits)}%`;
}

function letterRow(rows: ReadonlyArray<{ letter: string; count: number; percent: number | null }>, letter: string): { count: number; percent: number | null } {
  const row = rows.find((r) => r.letter === letter);
  return { count: row?.count ?? 0, percent: row?.percent ?? null };
}

function num(value: number | null, digits = 3): string {
  return value === null ? 'n/a' : value.toFixed(digits);
}

function ratio(value: number | null, digits = 3): string {
  return value === null ? 'n/a' : value.toFixed(digits);
}

/** The eight TOP_METRICS columns (GLOBAL over CONTEXT, per visual-spec §3). */
export function metricColumns(model: HudModel): MetricColumn[] {
  const globalRows = letterPercents(model.composition.counts);
  const contextRows = letterPercents(model.context.counts);
  const c = model.composition;
  const ctx = model.context;
  const column = (key: string, label: string, hint: string): MetricColumn => {
    const g = letterRow(globalRows, key);
    const l = letterRow(contextRows, key);
    return {
      key,
      label,
      global: `${g.count} · ${pct(g.percent)}`,
      context: `${l.count} · ${pct(l.percent)}`,
      hint,
    };
  };
  return [
    column('A', 'A', 'adenine, reference strand'),
    column('T', 'T', 'thymine, reference strand'),
    column('G', 'G', 'guanine, reference strand'),
    column('C', 'C', 'cytosine, reference strand'),
    {
      key: 'GC',
      label: 'GC',
      global: pct(c.gcFraction.value === null ? null : c.gcFraction.value * 100),
      context: pct(ctx.gcFraction.value === null ? null : ctx.gcFraction.value * 100),
      hint: '(G+C)/(A+C+G+T)',
    },
    column('N', 'AMBIG', 'IUPAC ambiguity codes'),
    {
      key: 'LEN',
      label: 'LENGTH',
      global: `${model.lengthBp.toLocaleString('en-US')} bp`,
      context: `${ctx.lengthBp} bp`,
      hint: 'record / window span',
    },
    {
      key: 'FEAT',
      label: 'FEATURES',
      global: model.annotation.featureCount === null ? '—' : `${model.annotation.featureCount}`,
      context: model.annotation.featureCount === null ? '—' : `${model.contextFeatureTotal ?? model.contextFeatures.length}`,
      hint: 'imported annotations (context = overlapping the window)',
    },
  ];
}

export interface Tick {
  /** 0..1 of the window width. */
  x: number;
  /** 1-based coordinate shown to the user. */
  label: number;
  major: boolean;
}

/** Global labels need room for coordinates; detail rulers keep their bp step. */
export function overviewTickStep(lengthBp: number, width: number): number {
  const target = lengthBp / Math.max(2, Math.floor(width / 90));
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, target)));
  return ([1, 2, 5, 10].find(n => n * magnitude >= target) ?? 10) * magnitude;
}

/**
 * Ruler ticks for one window. `windowStart` is 0-based; the label is 1-based.
 * Ticks are placed on the reference coordinates that fall inside the window,
 * so a wrapped window keeps monotonically increasing real numbers.
 */
export function rulerTicks(
  windowStart: number,
  windowLengthBp: number,
  step: number,
  recordLengthBp: number,
): Tick[] {
  const ticks: Tick[] = [];
  if (windowLengthBp <= 0) return ticks;
  const first = Math.floor(windowStart / step) * step;
  const last = windowStart + windowLengthBp;
  for (let pos = first; pos < last; pos += step) {
    if (pos < windowStart) continue;
    const offset = pos - windowStart;
    const wrapped = ((pos % recordLengthBp) + recordLengthBp) % recordLengthBp;
    // Major ticks are the round reference coordinates (…, 80, 90, 100, …), not a
    // fraction of the window: a wrapped window must keep the same ruler rhythm.
    const major = pos % 10 === 0;
    ticks.push({ x: offset / windowLengthBp, label: wrapped + 1, major });
  }
  return ticks;
}

/**
 * Offset of a focus base inside a window, in 0..windowLengthBp, or null when the
 * window does not contain it. Wrapping is handled here so no renderer has to
 * re-derive it with `%` arithmetic.
 */
export function windowOffset(
  windowStart: number,
  focusBp: number,
  windowLengthBp: number,
  recordLengthBp: number,
): number | null {
  const offset = (((focusBp - windowStart) % recordLengthBp) + recordLengthBp) % recordLengthBp;
  return offset < windowLengthBp ? offset : null;
}

export interface TrackRow {
  id: string;
  label: string;
  type: string;
  strand: string;
  /** 0..1 left edge and width inside the window. */
  left: number;
  width: number;
  lane: number;
  partialLeft: boolean;
  partialRight: boolean;
}

/**
 * Place features on a window track. Features that merely overlap the window
 * edge are clipped and reported as partial so a bar never implies a boundary
 * the annotation does not have.
 */
export function trackRows(
  features: ReadonlyArray<{ id: string; label: string; type: string; strand: string; parts: ReadonlyArray<{ start: number; end: number }> }>,
  windowStart: number,
  windowLengthBp: number,
  circularLengthBp?: number,
): TrackRow[] {
  const rows: TrackRow[] = [];
  const laneEnd: number[] = [];
  const sorted = [...features].sort((a, b) => {
    const aStart = Math.min(...a.parts.map((p) => p.start));
    const bStart = Math.min(...b.parts.map((p) => p.start));
    return aStart - bStart;
  });
  for (const feature of sorted) {
    const parts = feature.parts.flatMap(part => circularLengthBp && windowStart + windowLengthBp > circularLengthBp
      ? [part, { start: part.start + circularLengthBp, end: part.end + circularLengthBp }] : [part]);
    for (const part of parts) {
      const start = Math.max(part.start, windowStart);
      const end = Math.min(part.end, windowStart + windowLengthBp);
      if (end <= start) continue;
      const left = (start - windowStart) / windowLengthBp;
      const width = (end - start) / windowLengthBp;
      let lane = laneEnd.findIndex((edge) => edge <= left);
      if (lane < 0) {
        lane = laneEnd.length;
        laneEnd.push(0);
      }
      laneEnd[lane] = left + width;
      rows.push({
        id: feature.id,
        label: feature.label,
        type: feature.type,
        strand: feature.strand,
        left,
        width,
        lane,
        partialLeft: part.start < windowStart,
        partialRight: part.end > windowStart + windowLengthBp,
      });
    }
  }
  return rows;
}

export function laneCount(rows: readonly TrackRow[]): number {
  return rows.reduce((max, row) => Math.max(max, row.lane + 1), 0);
}

/** Point on a circular map: 0 bp at the top, clockwise. */
export function ringPoint(posBp: number, recordLengthBp: number): { angle: number; x: number; y: number } {
  const angle = recordLengthBp === 0 ? 0 : (posBp / recordLengthBp) * Math.PI * 2 - Math.PI / 2;
  return { angle, x: Math.cos(angle), y: Math.sin(angle) };
}

/** Sparkline path over a bin series in a `width`×`height` box. */
export function seriesPath(
  bins: readonly BinPoint[],
  pick: (bin: BinPoint) => number | null,
  width: number,
  height: number,
  range: { min: number; max: number },
): string {
  if (bins.length === 0) return '';
  const span = range.max - range.min || 1;
  const step = bins.length === 1 ? 0 : width / (bins.length - 1);
  let d = '';
  let drawing = false;
  bins.forEach((bin, index) => {
    const value = pick(bin);
    if (value === null || Number.isNaN(value)) {
      drawing = false;
      return;
    }
    const x = index * step;
    const y = height - ((value - range.min) / span) * height;
    d += `${drawing ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
    drawing = true;
  });
  return d;
}

/** Value range of a series, expanded so a flat line stays visible. */
export function seriesRange(bins: readonly BinPoint[], pick: (bin: BinPoint) => number | null): { min: number; max: number } {
  const values = bins.map(pick).filter((v): v is number => v !== null && !Number.isNaN(v));
  if (values.length === 0) return { min: 0, max: 1 };
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return { min: min - 0.05, max: max + 0.05 };
  return { min, max };
}

export { num, ratio, pct };
