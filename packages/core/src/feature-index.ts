/**
 * Feature range index: a pure in-memory spatial index over a record's
 * features, answering point and range queries on the internal 0-based half-open
 * coordinate system.
 *
 * Rationale (`docs/tasks/04-worker-index-persistence.md`): queries like "which
 * features overlap this window" arise repeatedly while scrolling; a feature can
 * have multiple genomic parts, so each part is indexed independently and each
 * hit carries the owning feature reference. No duplicating of feature payloads
 * is performed — the index stores lightweight references.
 *
 * Two shapes are exposed on purpose (`docs/interface-contracts.md:409`):
 *   - `query()`/`queryPoint()` return raw *spans*, one per genomic part. Use these
 *     for drawing tracks, where each part is a separate rectangle.
 *   - `queryPage()` returns a `FeaturePage` whose `total` counts *logical
 *     features* (a feature with three parts in the window counts once), sorted by
 *     the first declared part. Use this for panels and the wire protocol, where
 *     `items.length` must never stand in for the total.
 *
 * This module is pure: it never touches the DOM, filesystem, or timers.
 */

import type { Feature, FeaturePage, Interval } from './types.ts';
import { InputError } from './errors.ts';

/** A single indexed span (one part of one feature). */
export interface FeatureSpanEntry {
  feature: Feature;
  /** Index of `feature.parts[partIndex]` that this span came from. */
  partIndex: number;
  /** Internal interval of this part's display span. */
  interval: Interval;
}

export interface FeatureQueryResult {
  schemaVersion: 1;
  /** Number of overlapping spans (not logical features). */
  total: number;
  spans: FeatureSpanEntry[];
}

const DEFAULT_LIMIT = 256;

/**
 * Build a feature range index for one record. `lengthBp` bounds the valid
 * coordinate space and is validated on insert (parts outside are rejected).
 */
export class FeatureRangeIndex {
  private readonly spans: FeatureSpanEntry[] = [];
  private sorted = false;

  constructor(
    private readonly recordId: string,
    private readonly lengthBp: number,
  ) {
    if (!Number.isSafeInteger(lengthBp) || lengthBp < 0) {
      throw new InputError('INVALID_RANGE', 'lengthBp must be a non-negative safe integer');
    }
  }

  /** Insert one feature's parts into the index. Returns number of spans added. */
  add(feature: Feature): number {
    if (feature.recordId !== this.recordId) {
      throw new InputError('MISMATCHED_RECORD', 'feature recordId does not match index recordId');
    }
    let added = 0;
    for (let i = 0; i < feature.parts.length; i++) {
      const part = feature.parts[i];
      if (!(part instanceof Object)) continue;
      const { start, end } = part as unknown as Interval;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
        throw new InputError('INVALID_RANGE', `feature ${feature.id} part ${i} has non-integer coordinates`);
      }
      if (start < 0 || end > this.lengthBp || start >= end) {
        throw new InputError(
          'OUT_OF_BOUNDS',
          `feature ${feature.id} part ${i} interval [${start},${end}) out of [0,${this.lengthBp})`,
        );
      }
      this.spans.push({ feature, partIndex: i, interval: { start, end } });
      added++;
    }
    this.sorted = false;
    return added;
  }

  /** Number of indexed spans. */
  get size(): number {
    return this.spans.length;
  }

  private ensureSorted(): void {
    if (this.sorted) return;
    this.spans.sort((a, b) => a.interval.start - b.interval.start || a.interval.end - b.interval.end);
    this.sorted = true;
  }

  private overlapping(start: number, end: number): FeatureSpanEntry[] {
    this.ensureSorted();
    const hits: FeatureSpanEntry[] = [];
    for (const s of this.spans) {
      const iv = s.interval;
      // half-open overlap: [a,b) intersects [start,end)
      if (iv.start < end && start < iv.end) hits.push(s);
    }
    return hits;
  }

  /**
   * Query all indexed spans overlapping `[start,end)` (half-open). Returns
   * spans in ascending start order (ties by end). Payload references are
   * shared, not cloned.
   */
  query(start: number, end: number): FeatureQueryResult {
    this.assertQueryRange(start, end);
    const hits = this.overlapping(start, end);
    return { schemaVersion: 1, total: hits.length, spans: hits };
  }

  /** Point query: spans containing a single internal position `pos` (0-based). */
  queryPoint(pos: number): FeatureQueryResult {
    if (!Number.isSafeInteger(pos) || pos < 0 || pos >= this.lengthBp) {
      throw new InputError('OUT_OF_BOUNDS', `point ${pos} out of [0,${this.lengthBp})`);
    }
    return this.query(pos, pos + 1);
  }

  /**
   * Paged query over logical features: a feature whose parts straddle the window
   * (or the origin) appears once. `total` is the complete number of matching
   * features; `items` is only the requested page.
   *
   * Ordering is by the feature's first declared part (independent of the window,
   * which for a window may differ from `parts[0]`), then by `feature.id`, so
   * paging is stable across calls and independent of insertion order.
   */
  queryPage(
    datasetRevision: string,
    start: number,
    end: number,
    offset = 0,
    limit = DEFAULT_LIMIT,
  ): FeaturePage {
    this.assertQueryRange(start, end);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new InputError('INVALID_RANGE', 'offset must be a non-negative safe integer');
    }
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new InputError('INVALID_RANGE', 'limit must be a positive safe integer');
    }
    const firstVisiblePart = new Map<string, { feature: Feature; visible: number }>();
    for (const span of this.overlapping(start, end)) {
      const previous = firstVisiblePart.get(span.feature.id);
      if (previous === undefined) {
        firstVisiblePart.set(span.feature.id, { feature: span.feature, visible: span.feature.parts[0]?.start ?? 0 });
      }
    }
    const ordered = [...firstVisiblePart.values()].sort(
      (a, b) => a.visible - b.visible || (a.feature.id < b.feature.id ? -1 : a.feature.id > b.feature.id ? 1 : 0),
    );

    return {
      schemaVersion: 1,
      datasetRevision,
      recordId: this.recordId,
      total: ordered.length,
      offset,
      limit,
      items: ordered.slice(offset, offset + limit).map((entry) => entry.feature),
    };
  }

  /** Point variant of {@link queryPage}: features covering one base. */
  queryPointPage(datasetRevision: string, pos: number, offset = 0, limit = DEFAULT_LIMIT): FeaturePage {
    if (!Number.isSafeInteger(pos) || pos < 0 || pos >= this.lengthBp) {
      throw new InputError('OUT_OF_BOUNDS', `point ${pos} out of [0,${this.lengthBp})`);
    }
    return this.queryPage(datasetRevision, pos, pos + 1, offset, limit);
  }

  private assertQueryRange(start: number, end: number): void {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      throw new InputError('SAFE_INTEGER_EXCEEDED', 'query bounds must be safe integers');
    }
    if (start < 0 || end > this.lengthBp || end < start) {
      throw new InputError('OUT_OF_BOUNDS', `query [${start},${end}) out of [0,${this.lengthBp})`);
    }
  }
}
