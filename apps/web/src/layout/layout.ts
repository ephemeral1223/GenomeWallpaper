/**
 * Static HUD layout engine (task 05).
 *
 * Single source of truth: every DOM/SVG/WebGL overlay consumes the result of
 * `computeLayout`, never recomputes its own proportions. All values are in CSS
 * px (already scaled by `s` and offset by `ox/oy`), per
 * `docs/visual-spec.md` §2.
 *
 * Rules implemented:
 *   - 16:9 (or narrower): `s=min(W/1920,H/1080)`; origin `ox=(W-1920s)/2`,
 *     `oy=(H-1080s)/2`.
 *   - Wide (`W/H>16/9`): `s=H/1080`, `E=W/s-1920`, origin `(0,0)`; the right
 *     regions expand by `E` in logical width before scaling. TOP_METRICS top
 *     eight columns spread with `k=(1474+E)/1474`; LOWER_DETAIL keeps x=1158
 *     and grows width by `E`.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type RegionId =
  | 'PAGE'
  | 'HEADER'
  | 'HEADER_MAIN'
  | 'HEADER_TABS'
  | 'MINI_GC'
  | 'MINI_DINUCL'
  | 'TOP_METRICS'
  | 'RECORD_INFO'
  | 'MAIN'
  | 'MAIN_TITLE'
  | 'MAIN_RULER'
  | 'MAIN_SCENE'
  | 'MAIN_SEQUENCE'
  | 'MAIN_FOOTER'
  | 'LOWER_LEFT'
  | 'LOWER_MAPS'
  | 'LOWER_STATS'
  | 'LOWER_DETAIL';

export interface Viewport {
  width: number;
  height: number;
}

export interface Layout {
  viewport: Viewport;
  width: number;
  height: number;
  /** scale factor */
  s: number;
  originX: number;
  originY: number;
  /** wide-mode logical extra width (0 when not wide) */
  E: number;
  wide: boolean;
  regions: Record<RegionId, Rect>;
  /** the eight TOP_METRICS columns, in CSS px */
  topMetricsColumns: Rect[];
}

/** Base logical (1920×1080) region rectangles. */
const BASE: Record<RegionId, Rect> = {
  PAGE: { x: 36, y: 39, width: 1847, height: 1003 },
  HEADER: { x: 36, y: 39, width: 1847, height: 60 },
  HEADER_MAIN: { x: 36, y: 39, width: 1847, height: 40 },
  HEADER_TABS: { x: 293, y: 81, width: 837, height: 18 },
  MINI_GC: { x: 36, y: 117, width: 177, height: 60 },
  MINI_DINUCL: { x: 232, y: 117, width: 139, height: 80 },
  TOP_METRICS: { x: 409, y: 117, width: 1474, height: 80 },
  RECORD_INFO: { x: 36, y: 215, width: 335, height: 414 },
  MAIN: { x: 409, y: 215, width: 1474, height: 414 },
  MAIN_TITLE: { x: 409, y: 215, width: 1474, height: 20 },
  MAIN_RULER: { x: 409, y: 236, width: 1474, height: 19 },
  MAIN_SCENE: { x: 409, y: 257, width: 1474, height: 331 },
  MAIN_SEQUENCE: { x: 409, y: 589, width: 1474, height: 22 },
  MAIN_FOOTER: { x: 409, y: 612, width: 1474, height: 17 },
  LOWER_LEFT: { x: 36, y: 667, width: 335, height: 375 },
  LOWER_MAPS: { x: 409, y: 667, width: 477, height: 375 },
  LOWER_STATS: { x: 919, y: 667, width: 218, height: 375 },
  LOWER_DETAIL: { x: 1158, y: 667, width: 725, height: 375 },
};

/** The eight TOP_METRICS columns: left boundary and width. */
const TOP_COLUMN_LEFT = [409, 605, 802, 997, 1176, 1354, 1530, 1719];
const TOP_COLUMN_WIDTH = [160, 160, 160, 160, 160, 160, 160, 164];

function clampSize(w: number, h: number): Viewport {
  const width = Number.isFinite(w) && w > 0 ? w : 1920;
  const height = Number.isFinite(h) && h > 0 ? h : 1080;
  return { width, height };
}

export interface LayoutOptions {
  /** Fit the existing page into the viewport without cropping any panels. */
  edgeToEdge?: boolean;
  /** Host work-area bottom exclusion divided by its monitor height. */
  bottomInsetRatio?: number;
}

export function normalizeBottomInsetRatio(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < .5 ? value : 0;
}

export function computeLayout(viewportInput: Viewport, options: LayoutOptions = {}): Layout {
  const viewport = clampSize(viewportInput.width, viewportInput.height);
  const { width: W, height: H } = viewport;
  const wide = W / H > 16 / 9;
  let s: number;
  let originX: number;
  let originY: number;
  let E = 0;

  if (wide) {
    s = H / 1080;
    originX = 0;
    originY = 0;
    E = W / s - 1920;
  } else {
    s = Math.min(W / 1920, H / 1080);
    originX = (W - 1920 * s) / 2;
    originY = (H - 1080 * s) / 2;
  }

  const k = (1474 + E) / 1474;
  let regions = {} as Record<RegionId, Rect>;
  for (const id of Object.keys(BASE) as RegionId[]) {
    const b = BASE[id];
    let lx = b.x;
    let lw = b.width;
    if (wide) {
      if (id === 'LOWER_DETAIL') {
        lw += E; // x stays 1158
      } else if (
        id === 'PAGE' ||
        id === 'HEADER' ||
        id === 'HEADER_MAIN' ||
        id === 'HEADER_TABS' ||
        id === 'MAIN' ||
        id.startsWith('MAIN_') ||
        id === 'TOP_METRICS'
      ) {
        lw += E;
      }
    }
    regions[id] = {
      x: originX + s * lx,
      y: originY + s * b.y,
      width: s * lw,
      height: s * b.height,
    };
  }
  // TOP_METRICS top eight columns, wide-aware via k.
  let topMetricsColumns: Rect[] = TOP_COLUMN_LEFT.map((left, i) => {
    const lx = 409 + (left - 409) * k;
    const lw = TOP_COLUMN_WIDTH[i] ?? 160;
    return {
      x: originX + s * lx,
      y: originY + s * 117,
      width: s * lw * k,
      height: s * 80,
    };
  });

  if (options.edgeToEdge) {
    // Reallocate panel rectangles rather than scaling/cropping the completed
    // page. Fonts and molecular geometry retain their original layout scale.
    const page = regions.PAGE;
    const bottom = Math.max(38 * s, H * normalizeBottomInsetRatio(options.bottomInsetRatio));
    const availableHeight = H - bottom;
    const fit = (r: Rect): Rect => ({
      x: (r.x - page.x) * W / page.width,
      y: (r.y - page.y) * availableHeight / page.height,
      width: r.width * W / page.width,
      height: r.height * availableHeight / page.height,
    });
    regions = Object.fromEntries(Object.entries(regions).map(([id, rect]) => [id, fit(rect)])) as Record<RegionId, Rect>;
    topMetricsColumns = topMetricsColumns.map(fit);
    originX = 0; originY = 0;
  }

  return {
    viewport,
    width: W,
    height: H,
    s,
    originX,
    originY,
    E,
    wide,
    regions,
    topMetricsColumns,
  };
}

export const REGION_IDS: RegionId[] = Object.keys(BASE) as RegionId[];
export { BASE as BASE_REGIONS };
