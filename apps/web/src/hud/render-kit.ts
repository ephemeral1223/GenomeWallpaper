/**
 * Static HUD renderer (task 05).
 *
 * Draws the eighteen layout regions from one `HudModel` + `computeLayout()`
 * result. Nothing here computes biology: every count, fraction, restriction
 * hit, codon and coordinate already exists in the model, and every rectangle
 * comes from the layout engine. The renderer only maps values to geometry.
 *
 * The main chain itself is task 06; this module deliberately draws guides and
 * the real sequence ruler instead of faking a molecule.
 */
import type { Feature } from '../../../../packages/core/src/index.ts';
import type { Layout, RegionId } from '../layout/layout.ts';
import { el, svg } from '../ui/dom.ts';

export type Child = Node | string | number | null | undefined | false;

export const n = (value: number): string => value.toLocaleString('en-US');

export function regionBox(layout: Layout, id: RegionId, className = '', children: Child[] = []): HTMLDivElement {
  const r = layout.regions[id];
  return el(
    'div',
    {
      class: `hud-region ${className}`.trim(),
      data: { region: id },
      style: {
        position: 'absolute',
        left: `${r.x}px`,
        top: `${r.y}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      },
    },
    children,
  );
}

export function panelHead(title: string, scope: string | null, right: string | null = null): HTMLDivElement {
  return el('div', { class: 'panel__head' }, [
    el('span', { class: 'panel__title', text: title }),
    scope ? el('span', { class: 'panel__scope', text: scope }) : null,
    right ? el('span', { class: 'panel__right mono', text: right }) : null,
  ]);
}

export function svgBox(width: number, height: number, className: string, children: Child[]): SVGElement {
  return svg('svg', {
    class: className,
    attrs: { width, height, viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', style: `--svg-height:${height}px` },
    children,
  });
}

export function kv(key: string, value: string, cls = ''): HTMLDivElement {
  return el('div', { class: `kv ${cls}`.trim() }, [
    el('span', { class: 'kv__k', text: key }),
    el('span', { class: 'kv__v mono', text: value }),
  ]);
}

export function section(title: string, scope: string, children: Child[], cls = ''): HTMLDivElement {
  return el('div', { class: `section ${cls}`.trim() }, [panelHead(title, scope), ...children]);
}

/** Colour class per annotation family; the palette lives in CSS. */
export function typeTone(type: string): string {
  if (type === 'gene') return 'tone-a';
  if (type === 'CDS') return 'tone-b';
  if (type === 'regulatory' || type === 'rep_origin') return 'tone-c';
  if (type === 'repeat_region' || type === 'mobile_element') return 'tone-d';
  if (type === 'source') return 'tone-e';
  return 'tone-f';
}

export function featureRange(feature: Feature): { start: number; end: number } {
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  for (const part of feature.parts) {
    start = Math.min(start, part.start);
    end = Math.max(end, part.end);
  }
  return { start: Number.isFinite(start) ? start : 0, end };
}

export function strandGlyph(strand: string): string {
  return strand === '+' ? '+' : strand === '-' ? '−' : '·';
}
