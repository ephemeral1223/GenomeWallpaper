/**
 * Main column: record information, title line, ruler, scene guides, sequence
 * strip and footer (task 05).
 *
 * This module supplies the coordinate frame and view hosts; task06's shared
 * renderer binds the committed snapshot to those hosts after composition.
 */
import type { Feature } from '../../../../packages/core/src/index.ts';
import type { HudModel } from '../data/hud-model.ts';
import type { Layout } from '../layout/layout.ts';
import { el, svg } from '../ui/dom.ts';
import type { HudStrings } from './i18n.ts';
import { kv, n, panelHead, regionBox, svgBox } from './render-kit.ts';
import { pct, rulerTicks, windowOffset } from './view-model.ts';
import { annotationHistogram } from './render-detail-graphics.ts';
import { enzymeRows } from './render-controls.ts';
import type { HudUiState } from './ui-state.ts';

function coords1(start: number, end: number): string {
  return `${n(start + 1)}–${n(end)}`;
}

function featureCoords(feature: Feature): string {
  const first = feature.parts[0];
  const last = feature.parts[feature.parts.length - 1];
  if (!first || !last) return '—';
  return coords1(first.start, last.end);
}

export function renderRecordInfo(layout: Layout, model: HudModel, t: HudStrings, uiScale = 1, ui?: HudUiState): HTMLDivElement {
  const annotation = model.annotation;

  const transcripts = annotation.countsByType ? annotation.countsByType['transcript'] ?? 0 : null;
  const current = model.currentFeature;
  const resistance = model.resistance;

  return regionBox(layout, 'RECORD_INFO', 'panel record', [
    el('div', { class: 'record__identity' }, [
      el('div', { class: 'record__name mono', text: model.recordName, title: model.definition ?? model.recordName }),
      el('div', { class: 'record__ids mono' }, [
        el('span', { text: model.accession ?? t.notProvided }),
        model.version ? el('span', { class: 'dim', text: `  ${model.version}` }) : null,
      ]),
      el('div', { class: 'record__definition', text: model.definition ?? t.notProvided }),
    ]),
    el('div', { class: 'record__meta' }, [
      kv(t.length, `${n(model.lengthBp)} bp`),
      kv(t.topology, `${model.topology.toUpperCase()}`),
      kv(t.molecule, model.molecule),
      kv(t.strandedness, model.strandedness),
      kv(t.format, model.sourceFormat),
      kv(t.source, model.sourceFile ?? t.notProvided),
      kv(t.revision, model.datasetRevision),
    ]),
    el('div', { class: 'section' }, [
      panelHead(t.annotation, t.scopeGlobal, null),
      el('div', { class: 'counts' }, [
        el('span', { class: 'counts__item' }, [
          el('span', { class: 'counts__v mono', text: annotation.featureCount === null ? t.unclear : n(annotation.featureCount) }),
          el('span', { class: 'counts__k', text: t.features }),
        ]),
        el('span', { class: 'counts__item' }, [
          el('span', { class: 'counts__v mono', text: annotation.geneCount === null ? t.unclear : n(annotation.geneCount) }),
          el('span', { class: 'counts__k', text: t.genes }),
        ]),
        el('span', { class: 'counts__item' }, [
          el('span', { class: 'counts__v mono', text: annotation.cdsCount === null ? t.unclear : n(annotation.cdsCount) }),
          el('span', { class: 'counts__k', text: t.cds }),
        ]),
        el('span', { class: 'counts__item' }, [
          el('span', { class: 'counts__v mono', text: transcripts === null ? t.unclear : n(transcripts) }),
          el('span', { class: 'counts__k', text: t.transcripts }),
        ]),
      ]),
      annotation.annotationStatus === 'notProvided'
        ? el('div', { class: 'note', text: t.noAnnotation })
        : annotationHistogram(model, uiScale > 1.25 ? 3 : 7),
    ]),
    el('div', { class: 'section' }, [
      panelHead(t.currentFeature, t.scopeContext, current ? current.type : null),
      current
        ? el('div', { class: 'feature', data: { featureId: current.id } }, [
            el('div', { class: 'feature__name', text: current.label, title: current.label }),
            el('div', { class: 'feature__row mono' }, [
              el('span', { class: `strand ${current.strand === '-' ? 'strand--minus' : current.strand === '+' ? 'strand--plus' : 'strand--none'}`, text: current.strand }),
              el('span', { text: featureCoords(current) }),
              el('span', { class: 'dim', text: `${n(current.parts.reduce((sum, part) => sum + (part.end - part.start), 0))} bp` }),
            ]),
            current.qualifiers['product']
              ? el('div', { class: 'feature__product', text: current.qualifiers['product'].join('; ') })
              : el('div', { class: 'feature__product dim', text: t.notProvided }),
          ])
        : el('div', { class: 'note', text: t.notProvided }),
    ]),
    el('div', { class: 'section' }, [
      panelHead(t.enzymes, t.scopeGlobal, t.theoretical),
      el('div', { class: 'enzyme-list' }, enzymeRows(model, t, ui)),
      el('div', {
        class: 'note',
        text:
          annotation.annotationStatus === 'notProvided'
            ? t.resistance + ': ' + t.notProvided
            : resistance.length > 0
              ? t.resistance + ': ' + n(resistance.length)
              : t.resistance + ': ' + t.resistanceNone,
      }),
    ]),
  ]);
}

export function renderMainTitle(layout: Layout, model: HudModel, t: HudStrings, ui?: HudUiState): HTMLDivElement {
  const focus = model.focusBase.position1;
  return regionBox(layout, 'MAIN_TITLE', 'main-title', [
    el('span', { class: 'main-title__name', text: t.mainChain }),
    el('span', { class: 'main-title__scope mono', text: `${t.scopeDetail} · ${n(model.detail.lengthBp)} bp` }),
    el('span', { class: 'main-title__focus mono', text: `${t.focus} ${n(focus)} · ${model.focusBase.base}/${model.focusBase.complement}` }),
    el('span', { class: 'main-title__demo mono', text: model.demoLabel ?? '' }),
  ]);
}

export function renderMainRuler(layout: Layout, model: HudModel, t: HudStrings, ui?: HudUiState): HTMLDivElement {
  const region = layout.regions.MAIN_RULER;
  const width = region.width / layout.s;
  const height = region.height / layout.s;
  const padding = ui?.playing && model.lengthBp > model.detail.lengthBp + 20 ? 10 : 0;
  const ticks = rulerTicks(model.detail.start - padding, model.detail.lengthBp + 2 * padding, 5, model.lengthBp);
  const focusOffset = windowOffset(model.detail.start, model.focusBase.position1 - 1, model.detail.lengthBp, model.lengthBp);
  const focusX = focusOffset === null ? null : (focusOffset + 0.5) * (width / model.detail.lengthBp);

  const ruler = svgBox(width, height, 'ruler', [
      svg('path', { class: 'ruler__axis', attrs: { d: `M0 ${height - 9}H${width}` } }),
      svg('g', { class: 'ruler__marks', children: ticks.map(tick => svg('g', {
        class: 'ruler__mark', attrs: { 'data-ruler-tick': String(tick.label), style: `transform:translateX(${(((tick.x * (model.detail.lengthBp + 2 * padding) - padding) / model.detail.lengthBp) * width).toFixed(3)}px)` },
        children: [svg('path', { class: `ruler__tick${tick.major ? ' ruler__tick--major' : ''}`, attrs: { d: `M0 ${height - 9}V${height - (tick.major ? 13 : 11)}` } }),
          ...(tick.major ? [svg('text', { class: 'ruler__label mono', attrs: { x: 0, y: 14, 'text-anchor': 'start' }, text: n(tick.label) })] : [])],
      })) }),
      focusX === null ? null : svg('path', { class: 'ruler__focus', attrs: { d: `M${focusX.toFixed(2)} 0V${height - 6}` } }),
  ]);
  ruler.setAttribute('data-bp-map', 'window');
  ruler.setAttribute('data-record-length', String(model.lengthBp));
  ruler.setAttribute('data-window-start', String(model.detail.start));
  ruler.setAttribute('data-window-length', String(model.detail.lengthBp));
  ruler.setAttribute('aria-label', t.window + ' ' + spanText(model.detail.start, model.detail.lengthBp, model.lengthBp));

  const summary = panelHead(t.scopeDetail === '细节' ? '细节窗口' : 'DETAIL WINDOW', null, n(model.detail.lengthBp) + ' bp');
  summary.title = t.scopeDetail === '细节'
    ? `当前显示 ${model.detail.lengthBp} 个碱基位置。${ui?.settings.detailSizing === 'fixed' ? '固定窗口大小。' : '窗口大小随画面宽高比自动调整。'}可在仪表盘的“细节窗口”中调整。`
    : `Showing ${model.detail.lengthBp} base positions. ${ui?.settings.detailSizing === 'fixed' ? 'Fixed window size.' : 'Window size follows the viewport aspect ratio.'} Adjust the detail window in the dashboard.`;
  return regionBox(layout, 'MAIN_RULER', 'main-ruler', [
    summary,
    ruler,
  ]);
}

export function renderMainScene(layout: Layout, model: HudModel, t: HudStrings, ui?: HudUiState): HTMLDivElement {
  return regionBox(layout, 'MAIN_SCENE', 'scene', [
    el('div', { class: 'helix-host helix-host--main', data: { helixView: 'main' } }),
  ]);
}

export function renderMainSequence(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  const bases = Array.from(model.detail.sequence);
  return regionBox(layout, 'MAIN_SEQUENCE', 'sequence', [
    el('span', { class: 'sequence__label mono', text: `${t.plus} ${coords1(model.detail.start, model.detail.start + model.detail.lengthBp)}` }),
    el(
      'span',
      { class: 'sequence__bases mono' },
      bases.map((base, index) => {
        const position = (model.detail.start + index) % model.lengthBp;
        return el('span', {
          class: `base base--${base.toLowerCase()}${position === model.focusBase.position1 - 1 ? ' base--focus' : ''}`,
          text: base,
          title: `${n(position + 1)} ${base}`,
        });
      }),
    ),
    el('span', { class: 'sequence__legend mono', text: `${t.scale} · ${pct(model.composition.gcFraction.value === null ? null : model.composition.gcFraction.value * 100)}` }),
  ]);
}

/** 1-based span text; a window that crosses the origin is written 3,437–4,361 ⟲ 1–1,123. */
function spanText(start: number, lengthBp: number, recordLengthBp: number): string {
  const start1 = start + 1;
  const end = start + lengthBp;
  if (end <= recordLengthBp) return `${n(start1)}–${n(end)}`;
  return `${n(start1)}–${n(recordLengthBp)} ⟲ 1–${n(end - recordLengthBp)}`;
}

export function renderMainFooter(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  return regionBox(layout, 'MAIN_FOOTER', 'footer mono', [
    el('span', { text: `${t.window} ${spanText(model.detail.start, model.detail.lengthBp, model.lengthBp)} · ${n(model.detail.lengthBp)} bp` }),
    el('span', { text: `${t.context} ${spanText(model.context.start, model.context.lengthBp, model.lengthBp)} · ${n(model.context.lengthBp)} bp` }),
    el('span', { text: model.topology.toUpperCase() }),
    el('span', { text: `${t.forward} 5'→3'` }),
    el('span', { text: `${t.reverse} 3'→5'` }),
    el('span', { text: `rev ${model.datasetRevision}` }),
  ]);
}
