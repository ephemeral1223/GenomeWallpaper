/**
 * Real DOM measurements for a capture state (task 05 T05-04/T05-07).
 *
 * Everything here reads the rendered page: region rectangles and overflow come
 * from layout DOM nodes, font readiness from `document.fonts`. A missing region
 * is reported as overflowing instead of being silently skipped, so a partial
 * render can never look complete.
 */
import type { Layout } from '../layout/layout.ts';
import { REGION_IDS } from '../layout/layout.ts';
import type { DomMeasure, FontReport, RegionMeasure } from './visual-harness.ts';

export const FONT_FAMILIES = ['Rajdhani', 'IBM Plex Mono', 'Noto Sans SC'];

function measureRegion(node: HTMLElement | null, fallback: { x: number; y: number; width: number; height: number }): RegionMeasure {
  if (!node) {
    return {
      ...fallback,
      clientWidth: 0,
      clientHeight: 0,
      scrollWidth: 0,
      scrollHeight: 0,
      overflowX: true,
      overflowY: true,
    };
  }
  const box = node.getBoundingClientRect();
  const width = Math.round(box.width) || Math.round(fallback.width);
  const height = Math.round(box.height) || Math.round(fallback.height);
  const clientWidth = node.clientWidth || width;
  const clientHeight = node.clientHeight || height;
  const scrollWidth = node.scrollWidth || clientWidth;
  const scrollHeight = node.scrollHeight || clientHeight;
  return {
    x: box.left,
    y: box.top,
    width,
    height,
    clientWidth,
    clientHeight,
    scrollWidth,
    scrollHeight,
    overflowX: scrollWidth > clientWidth + 1,
    overflowY: scrollHeight > clientHeight + 1,
  };
}

/** Measure every named region plus document-level overflow. */
export function measureDom(root: HTMLElement, layout: Layout, doc: Document = document): DomMeasure {
  const regions: Record<string, RegionMeasure> = {};
  const overflowing: string[] = [];
  for (const id of REGION_IDS) {
    const node = root.querySelector<HTMLElement>(`[data-region="${id}"]`);
    const measured = measureRegion(node, layout.regions[id]);
    regions[id] = measured;
    if (measured.overflowX || measured.overflowY) overflowing.push(id);
  }
  const view = doc.defaultView;
  const clippedText: string[] = [];
  let ellipsisCount = 0;
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
    if (node.children.length > 0) continue;
    const text = (node.textContent ?? '').trim();
    if (!text) continue;
    // Occluded projected labels have display:none, hence no painted bounds.
    if (node.getClientRects().length === 0) continue;
    if (node.namespaceURI === 'http://www.w3.org/2000/svg') {
      if (node.tagName.toLowerCase() !== 'text') continue; // title/desc are hover metadata, not painted glyphs.
      // SVG has no HTML scrollbox: compare rendered glyph bounds with the SVG
      // viewport so scaled text clipped by that viewport is still detected.
      const svg = node.closest('svg');
      if (svg) {
        const box = node.getBoundingClientRect(), bounds = svg.getBoundingClientRect();
        if (box.left < bounds.left - 1 || box.top < bounds.top - 1 || box.right > bounds.right + 1 || box.bottom > bounds.bottom + 1) clippedText.push('svg text: ' + text.slice(0, 40));
      }
      continue;
    }
    if (node.scrollWidth <= node.clientWidth + 1) continue;
    const style = view ? view.getComputedStyle(node) : null;
    if (style && style.textOverflow === 'ellipsis') {
      ellipsisCount += 1;
      continue;
    }
    const cls = node.className && typeof node.className === 'string' ? '.' + node.className.split(/\s+/)[0] : '';
    clippedText.push(`${node.tagName.toLowerCase()}${cls}: ${text.slice(0, 40)}`);
  }
  const documentElement = doc.documentElement;
  const fontFloor = { minBody: null as number | null, minDetail: null as number | null, violations: [] as string[] };
  if (root.querySelector('.hud')?.getAttribute('data-locale') === 'zh' && view) {
    for (const node of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
      if (node.children.length || !node.textContent?.trim() || node.getClientRects().length === 0) continue;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      // SVG font-size is in viewBox units; use its actual screen transform.
      const matrix = node.namespaceURI === 'http://www.w3.org/2000/svg'
        ? (node as unknown as SVGGraphicsElement).getScreenCTM?.() : null;
      const screenScale = matrix ? Math.hypot(matrix.c, matrix.d) : 1;
      const size = parseFloat(style.fontSize) * screenScale / layout.s;
      const detail = !!node.closest('.lower-detail');
      const key = detail ? 'minDetail' : 'minBody';
      fontFloor[key] = fontFloor[key] === null ? size : Math.min(fontFloor[key]!, size);
      if (size + 0.05 < 12) fontFloor.violations.push(node.tagName + ': ' + size.toFixed(2));
    }
  }
  const clientWidth = documentElement.clientWidth;
  const clientHeight = documentElement.clientHeight;
  const scrollWidth = documentElement.scrollWidth;
  const scrollHeight = documentElement.scrollHeight;
  return {
    viewport: {
      width: doc.defaultView?.innerWidth ?? clientWidth,
      height: doc.defaultView?.innerHeight ?? clientHeight,
      devicePixelRatio: doc.defaultView?.devicePixelRatio ?? 1,
    },
    document: {
      clientWidth,
      clientHeight,
      scrollWidth,
      scrollHeight,
      overflowX: scrollWidth > clientWidth + 1,
      overflowY: scrollHeight > clientHeight + 1,
    },
    regions,
    overflowing,
    clippedText,
    ellipsisCount,
    regionCount: Object.keys(regions).length,
    baseCount: root.querySelectorAll('.base').length,
    rulerLabels: Array.from(root.querySelectorAll('.ruler__label')).map((n) => n.textContent ?? ''),
    fontFloor,
  };
}

/** Which of the shipped families the browser actually resolved. */
export function measureFonts(doc: Document = document, families: string[] = FONT_FAMILIES): FontReport {
  const set = (doc as Document & { fonts?: FontFaceSet }).fonts;
  if (!set || typeof set.check !== 'function') {
    return { ready: false, families: families.map((family) => ({ family, loaded: false })) };
  }
  return {
    ready: set.status === 'loaded',
    families: families.map((family) => {
      let loaded = false;
      try {
        loaded = set.check(`12px "${family}"`);
      } catch {
        loaded = false;
      }
      return { family, loaded };
    }),
  };
}
