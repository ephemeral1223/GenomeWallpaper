/**
 * Header, tabs, mini charts and the top statistic band (task 05).
 *
 * Every visible number comes from the HUD model; the module only decides where
 * a value sits inside its layout region.
 */
import { dinucleotideCells, type HudModel } from '../data/hud-model.ts';
import type { Layout } from '../layout/layout.ts';
import { el, svg } from '../ui/dom.ts';
import type { HudStrings } from './i18n.ts';
import { n, panelHead, regionBox, svgBox } from './render-kit.ts';
import { metricColumns, pct, seriesPath, seriesRange } from './view-model.ts';
import type { HudUiState } from './ui-state.ts';

function sparkline(
  bins: HudModel['globalBins'],
  pick: (bin: HudModel['globalBins'][number]) => number | null,
  width: number,
  height: number,
): SVGElement {
  const range = seriesRange(bins, pick);
  const path = seriesPath(bins, pick, width, height - 1, range);
  return svgBox(width, height, 'spark', [
    svg('path', { class: 'spark__axis', attrs: { d: `M0 ${height - 0.5}H${width}` } }),
    svg('path', { class: 'spark__line', attrs: { d: path } }),
  ]);
}

export function renderHeader(layout: Layout, model: HudModel, t: HudStrings, locale: string, ui?: HudUiState): HTMLDivElement {
  const identity = model.demoLabel ?? [model.recordName, model.version].filter(Boolean).join(' · ');
  return regionBox(layout, 'HEADER_MAIN', 'header', [
    el('div', { class: 'header__left' }, [
      el('span', { class: 'header__record mono', text: identity, data: { locale } }),
    ]),
    el(
      'nav',
      { class: 'header__menu' },
      [el('button', { class: 'header__action mono', text: locale === 'zh' ? '仪表盘' : 'DASHBOARD', data: { control: 'console-open' },
        attrs: { type: 'button', 'aria-expanded': String(ui?.consoleOpen ?? false), 'aria-haspopup': 'dialog' } }),
       el('button', { class: 'header__action header__language mono', text: locale === 'zh' ? 'EN' : '中文', data: { control: 'locale-toggle' },
        attrs: { type: 'button', 'aria-label': locale === 'zh' ? 'Switch to English' : '切换为中文' } })],
    ),
  ]);
}

export function renderTabs(layout: Layout, t: HudStrings): HTMLDivElement {
  return regionBox(
    layout,
    'HEADER_TABS',
    'tabs',
    t.tabs.map((label, index) => el('span', { class: `tab${index === 0 ? ' tab--active' : ''}`, text: label })),
  );
}

export function renderMiniGc(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  const width = layout.regions.MINI_GC.width / layout.s;
  const height = layout.regions.MINI_GC.height / layout.s;
  const gc = model.composition.gcFraction.value;
  return regionBox(layout, 'MINI_GC', 'panel mini', [
    panelHead(t.globalGc, null, gc === null ? t.unclear : pct(gc * 100)),
    el('div', { class: 'mini__body' }, [sparkline(model.globalBins, (bin) => bin.gcFraction, width - 16, Math.max(12, height - 28))]),
  ]);
}

export function renderMiniDinucleotide(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  const cells = dinucleotideCells(model.dinucleotide);
  const max = cells.reduce((m, cell) => Math.max(m, cell.fraction), 0) || 1;
  return regionBox(layout, 'MINI_DINUCL', 'panel mini', [
    panelHead(t.dinucleotide, 'GLOBAL', null),
    el(
      'div',
      { class: 'dinuc' },
      cells.map((cell) =>
        el('div', {
          class: 'dinuc__cell',
          text: cell.key,
          title: `${cell.key} ${cell.count} (${pct(cell.fraction * 100)})`,
          style: { background: `rgba(112,208,240,${0.08 + 0.72 * cell.fraction / max})`, color: cell.fraction / max > .6 ? '#06151d' : '#8dbac5' },
        }),
      ),
    ),
  ]);
}

export function renderTopMetrics(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  const columns = metricColumns(model);
  const rects = layout.topMetricsColumns;
  return regionBox(layout, 'TOP_METRICS', 'top-metrics', [
    el('span', { class: 'top-metrics__caption mono', text: `${t.composition} · ${t.scopeGlobal} + ${t.scopeContext} · ${t.window} ${n(model.context.lengthBp)} bp` }),
    ...columns.map((column, index) => {
      const rect = rects[index];
      return el('div', {
        class: `metric ${index === 0 ? 'metric--first' : ''}`,
        data: { metric: column.key },
        style: {
          left: `${(rect?.x ?? 0) - layout.regions.TOP_METRICS.x}px`,
          width: `${rect?.width ?? 0}px`,
        },
      }, [
        el('span', { class: 'metric__label', text: column.label }),
        el('span', { class: 'metric__value mono', text: column.global }),
        el('span', { class: 'metric__context mono', text: `ctx ${column.context}`, title: column.hint }),
        ...(['A', 'T', 'G', 'C'].includes(column.key) ? [el('div', { class: 'metric__bars', title: column.hint }, [
          el('i', { style: { width: `${model.composition.counts[column.key.toLowerCase() as 'a'|'t'|'g'|'c'] / model.lengthBp * 100}%` } }),
          el('i', { style: { width: `${model.context.counts[column.key.toLowerCase() as 'a'|'t'|'g'|'c'] / model.context.lengthBp * 100}%` } }),
        ])] : []),
      ]);
    }),
  ]);
}
