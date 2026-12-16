/**
 * HUD composition root (task 05).
 *
 * Every region is drawn exactly once, at the rectangle the layout engine
 * produced, so the screenshot and the exported layout JSON cannot disagree.
 */
import type { HudModel } from '../data/hud-model.ts';
import { computeLayout, type Layout, type RegionId } from '../layout/layout.ts';
import { el } from '../ui/dom.ts';
import { reconcileChildren, discardDrafts } from '../ui/reconcile.ts';
import { regionBox } from './render-kit.ts';
import { STRINGS, htmlLang, type Locale } from './i18n.ts';
import { renderHeader, renderMiniDinucleotide, renderMiniGc, renderTabs, renderTopMetrics } from './render-shell.ts';
import {
  renderMainFooter,
  renderMainRuler,
  renderMainScene,
  renderMainSequence,
  renderMainTitle,
  renderRecordInfo,
} from './render-main.ts';
import { renderLowerDetail, renderLowerLeft, renderLowerMaps, renderLowerStats } from './render-lower.ts';
import { fitPanelCapacity,resetPanelCapacity } from './capacity.ts';
import { renderConsole } from './render-controls.ts';
import type { HudUiState } from './ui-state.ts';

export interface HudRenderInput {
  model: HudModel;
  layout: Layout;
  locale: Locale;
  /** User text scale (0.75–1.5). Text only: never geometry or the molecule. */
  uiScale?: number;
  /** Pending control values and the committed identity the panels must show. */
  ui?: HudUiState;
}

export interface RenderedHud {
  root: HTMLDivElement;
  layout: Layout;
  uiScale: number;
  rects: Record<RegionId, { x: number; y: number; width: number; height: number }>;
}

export const UI_SCALE_MIN = 0.75;
export const UI_SCALE_MAX = 1.5;
const previousTemplates=new WeakMap<HTMLElement,{context:string;regions:Map<string,string>}>();

export function clampUiScale(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 1;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, value));
}

function backdrop(layout: Layout): HTMLDivElement {
  return el('div', {
    class: 'hud__backdrop',
    style: {
      left: `${layout.originX}px`,
      top: `${layout.originY}px`,
      width: `${layout.width}px`,
      height: `${layout.height}px`,
    },
  });
}

function pageFrame(layout: Layout): HTMLDivElement {
  const page = layout.regions.PAGE;
  return el(
    'div',
    {
      class: 'page',
      data: { region: 'PAGE' },
      style: { left: `${page.x}px`, top: `${page.y}px`, width: `${page.width}px`, height: `${page.height}px` },
    },
    [
      el('span', { class: 'page__corner page__corner--tl' }),
      el('span', { class: 'page__corner page__corner--tr' }),
      el('span', { class: 'page__corner page__corner--bl' }),
      el('span', { class: 'page__corner page__corner--br' }),
    ],
  );
}

/** Title-bar plate: the visual band behind the brand row and the tab row. */
function headerBar(layout: Layout): HTMLDivElement {
  return regionBox(layout, 'HEADER', 'header-bar');
}

/** Thin outline around the main DNA window; its children are separate regions. */
function mainFrame(layout: Layout): HTMLDivElement {
  return regionBox(layout, 'MAIN', 'main-window');
}

export function renderHud(root: HTMLElement, input: HudRenderInput): RenderedHud {
  const { model, layout, locale, ui } = input;
  const uiScale = clampUiScale(input.uiScale);
  const t = STRINGS[locale];
  document.documentElement.lang = htmlLang(locale);

  const next = el(
    'div',
    {
      class: 'hud',
      data: { locale, topology: model.topology },
      attrs: { lang: htmlLang(locale) },
      style: { ['--s' as string]: String(layout.s), ['--ui' as string]: String(uiScale) },
    },
    [
      backdrop(layout),
      pageFrame(layout),
      headerBar(layout),
      mainFrame(layout),
      renderHeader(layout, model, t, locale, ui),
      renderTabs(layout, t),
      renderMiniGc(layout, model, t),
      renderMiniDinucleotide(layout, model, t),
      renderTopMetrics(layout, model, t),
      renderRecordInfo(layout, model, t, uiScale, ui),
      renderMainTitle(layout, model, t, ui),
      renderMainRuler(layout, model, t, ui),
      renderMainScene(layout, model, t, ui),
      renderMainSequence(layout, model, t),
      renderMainFooter(layout, model, t),
      renderLowerLeft(layout, model, t),
      renderLowerMaps(layout, model, t, ui),
      renderLowerStats(layout, model, t),
      renderLowerDetail(layout, model, t, ui),
      ui ? el('div', { class: 'hud-console-backdrop', data: { control: 'console-close' }, attrs: { hidden: '' } }) : null,
      ui ? renderConsole(model, t, ui) : null,
    ],
  );
  const staging = el('div', {}, [next]);
  // Compare immutable incoming markup, not the live DOM: its fitted captions,
  // capacity rows and GPU overlays are derived presentation state to retain.
  const context=`${locale}:${uiScale}:${layout.s}:${layout.width}:${layout.height}:${layout.originX}:${layout.originY}:${document.fonts?.status}:${document.documentElement.style.cssText}`;
  const previousTemplate=previousTemplates.get(root),templates=new Map<string,string>(),preserved=new Set<Element>();
  const liveRegions=new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-region]')).map(panel=>[panel.dataset.region!,panel]));
  for(const panel of next.querySelectorAll<HTMLElement>('[data-region]')){
    const id=panel.dataset.region!,html=panel.outerHTML;templates.set(id,html);
    const live=liveRegions.get(id);
    if(live&&previousTemplate?.context===context&&previousTemplate.regions.get(id)===html&&!live.querySelector('input,select,textarea,option'))preserved.add(live);
  }
  const previous = root.querySelector<HTMLElement>('[data-region="MAIN_TITLE"]');
  if (previous && (previous.dataset.datasetRevision !== model.datasetRevision || previous.dataset.recordId !== model.recordId)) discardDrafts(root);
  resetPanelCapacity(root,preserved);
  reconcileChildren(root, staging,preserved);
  previousTemplates.set(root,{context,regions:templates});
  const hud = root.querySelector<HTMLDivElement>('.hud')!;
  for (const panel of hud.querySelectorAll<HTMLElement>('[data-region]')) {
    panel.dataset.datasetRevision = model.datasetRevision;
    panel.dataset.recordId = model.recordId;
    panel.dataset.focusBp = String(model.focusBase.position1 - 1);
    panel.dataset.detailWindowBp = String(model.detail.lengthBp);
    panel.dataset.contextWindowBp = String(model.context.lengthBp);
    if (ui) panel.dataset.viewRevision = String(ui.viewRevision);
  }
  fitPanelCapacity(hud, locale,preserved);

  return { root: hud, layout, uiScale, rects: regionRects(layout) };
}

export function regionRects(layout: Layout): Record<RegionId, { x: number; y: number; width: number; height: number }> {
  const out = {} as Record<RegionId, { x: number; y: number; width: number; height: number }>;
  for (const [id, rect] of Object.entries(layout.regions) as Array<[RegionId, Layout['regions'][RegionId]]>) {
    out[id] = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }
  return out;
}

export { computeLayout };
