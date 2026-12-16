// @vitest-environment jsdom
/**
 * Task 05 render acceptance: the eighteen HUD regions are produced from the real
 * pBR322 record, positioned by computeLayout() alone, and the locale switch never
 * moves geometry.
 */
import { beforeEach, expect, test } from 'vitest';
import { DEMO_GENBANK } from '../src/data/demo-genbank.ts';
import { buildHudModel } from '../src/data/hud-model.ts';
import { REFERENCE_SCENARIO } from '../src/harness/scenario.ts';
import { computeLayout, REGION_IDS } from '../src/layout/layout.ts';
import { renderHud } from '../src/hud/render-hud.ts';

const model = buildHudModel(DEMO_GENBANK, REFERENCE_SCENARIO);
const VIEWPORT = { width: 1920, height: 1080 };

let host: HTMLDivElement;

beforeEach(() => {
  document.body.innerHTML = '';
  host = document.createElement('div');
  document.body.appendChild(host);
});

test('every layout region is rendered once at the exact layout rectangle', () => {
  const layout = computeLayout(VIEWPORT);
  renderHud(host, { model, layout, locale: 'en' });

  for (const id of REGION_IDS) {
    const nodes = host.querySelectorAll(`[data-region="${id}"]`);
    expect(nodes.length, `region ${id}`).toBe(1);
    const node = nodes[0] as HTMLElement;
    const rect = layout.regions[id];
    expect(node.style.left).toBe(`${rect.x}px`);
    expect(node.style.top).toBe(`${rect.y}px`);
    expect(node.style.width).toBe(`${rect.width}px`);
    expect(node.style.height).toBe(`${rect.height}px`);
  }
  expect(REGION_IDS.length).toBe(18);
});

test('the page is filled with the real demo record, not placeholder text', () => {
  const layout = computeLayout(VIEWPORT);
  renderHud(host, { model, layout, locale: 'en' });
  const text = host.textContent ?? '';

  expect(model.demoLabel).toBe('DEMO · pBR322 · J01749.1');
  expect(model.sourceFile).toBe('pbr322-j01749.1.gb');
  expect(text).toContain('DEMO · pBR322 · J01749.1');
  expect(text).toContain('pbr322-j01749.1.gb');
  expect(text).toContain('J01749.1');
  expect(text).toContain('4,361');
  expect(text.toUpperCase()).toContain('CIRCULAR');
  expect(text).toContain(model.definition);
  expect(text).not.toContain('focus 99 bp');
  expect(text).not.toContain('lorem');
  for (const enzyme of ['EcoRI', 'EcoRV', 'BamHI', 'HindIII', 'BsaI', 'BsmBI']) {
    expect(text, enzyme).toContain(enzyme);
  }
  for (const scope of ['GLOBAL', 'CONTEXT', 'DETAIL']) {
    expect(text, scope).toContain(scope);
  }
});

test('imported resistance evidence is listed once per distinct wording', () => {
  const signatures = model.resistance.map((row) => `${row.featureId}|${row.text.toLowerCase()}`);
  expect(new Set(signatures).size).toBe(signatures.length);
  expect(model.resistance.length).toBeGreaterThan(0);
});

test('the ruler labels round reference coordinates and keeps one focus guide', () => {
  const layout = computeLayout(VIEWPORT);
  renderHud(host, { model, layout, locale: 'en' });
  const labels = Array.from(host.querySelectorAll('.ruler__label')).map((node) => node.textContent);
  expect(labels.length).toBeGreaterThan(0);
  expect(labels).toEqual(['81', '91', '101', '111', '121']);
  expect(host.querySelectorAll('.ruler__focus').length).toBe(1);
});

test('the main sequence band carries one glyph per base of the 56 bp detail window', () => {
  const layout = computeLayout(VIEWPORT);
  renderHud(host, { model, layout, locale: 'en' });

  const bases = host.querySelectorAll('.base');
  expect(bases.length).toBe(56);
  expect(bases.length).toBe(model.detail.lengthBp);
  expect(host.querySelectorAll('.base--focus').length).toBe(1);
  const sequence = Array.from(bases).map((node) => node.textContent).join('');
  expect(sequence.toUpperCase()).toBe(model.detail.sequence.toUpperCase());
});

test('the locale switch translates labels without moving any region', () => {
  const layout = computeLayout(VIEWPORT);
  renderHud(host, { model, layout, locale: 'en' });
  const englishRects = Array.from(host.querySelectorAll('[data-region]')).map((node) => {
    const element = node as HTMLElement;
    return [element.dataset.region, element.style.left, element.style.top, element.style.width, element.style.height];
  });

  renderHud(host, { model, layout, locale: 'zh' });
  const chineseText = host.textContent ?? '';
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(chineseText).toContain('仪表盘');
  expect(chineseText).toContain('序列详情');
  expect(chineseText).toContain('全局图谱');
  expect(chineseText).toContain('理论识别／切割位点');
  expect(chineseText).toContain('DEMO · pBR322 · J01749.1');

  const chineseRects = Array.from(host.querySelectorAll('[data-region]')).map((node) => {
    const element = node as HTMLElement;
    return [element.dataset.region, element.style.left, element.style.top, element.style.width, element.style.height];
  });
  expect(chineseRects).toEqual(englishRects);
});

test('uiScale raises text only: same rectangles, --ui applied, clamped to 0.75..1.5', () => {
  const layout = computeLayout(VIEWPORT);
  renderHud(host, { model, layout, locale: 'zh', uiScale: 1.5 });
  const hud = host.querySelector('.hud') as HTMLElement;
  expect(hud.dataset.locale).toBe('zh');
  expect(hud.style.getPropertyValue('--ui')).toBe('1.5');
  expect(hud.style.getPropertyValue('--s')).toBe(String(layout.s));
  for (const id of REGION_IDS) {
    const node = host.querySelector(`[data-region="${id}"]`) as HTMLElement;
    const rect = layout.regions[id];
    expect(node.style.left).toBe(`${rect.x}px`);
    expect(node.style.width).toBe(`${rect.width}px`);
  }

  const rendered = renderHud(host, { model, layout, locale: 'en', uiScale: 4 });
  expect(rendered.uiScale).toBe(1.5);
  renderHud(host, { model, layout, locale: 'en', uiScale: 0.1 });
  expect((host.querySelector('.hud') as HTMLElement).style.getPropertyValue('--ui')).toBe('0.75');
});

test('graphical detail retains exact base pairing, cut positions and codon counts', () => {
  renderHud(host, { model, layout: computeLayout(VIEWPORT), locale: 'en' });
  const pairs = Array.from(host.querySelectorAll<SVGGElement>('.viz-base-pair'));
  expect(pairs.map(pair => pair.dataset.base).join('')).toBe(model.detail.sequence);
  expect(pairs.map(pair => pair.dataset.complement).join('')).toBe(model.detail.complement);
  for (const enzyme of model.enzymes) {
    const graphic=host.querySelector<SVGSVGElement>('.restriction-graphic')!;
    const marks=Array.from(graphic.querySelectorAll<SVGGElement>('.viz-hit')).filter(node=>node.dataset.enzyme===enzyme.id);
    for(const mark of marks){
      const source=model.restrictions.find(hit=>hit.id===mark.dataset.restrictionId)!;
      expect(source.enzymeId).toBe(enzyme.id);expect(Number(mark.dataset.position)).toBe(source.recognitionStart);
      expect((Number(graphic.dataset.windowStart)+Number(mark.dataset.windowOffset)+model.lengthBp)%model.lengthBp).toBe(source.recognitionStart);
    }
    // Every actual site within the displayed local window remains represented.
    for(const hit of model.restrictions.filter(hit=>hit.enzymeId===enzyme.id)){
      const offset=(hit.recognitionStart-Number(graphic.dataset.windowStart)+model.lengthBp)%model.lengthBp;
      if(offset<Number(graphic.dataset.windowLength))expect(marks.some(mark=>mark.dataset.restrictionId===hit.id)).toBe(true);
    }
  }
  expect(Array.from(host.querySelectorAll<SVGGElement>('.viz-codon')).map(node => [node.dataset.codon, Number(node.dataset.count)]))
    .toEqual(model.cds!.topCodons.map(codon => [codon.codon, codon.count]));
  expect(host.querySelector('.header__brand')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.header__language[data-control="locale-toggle"]')?.textContent).toBe('中文');
});
