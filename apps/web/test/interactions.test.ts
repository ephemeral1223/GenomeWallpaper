// @vitest-environment jsdom
/**
 * Task 07 interaction contract: every control in the console and every drawn
 * map routes through the single ViewController action path. The controller is
 * stubbed, so this test proves the wiring, not the science.
 */
import { beforeEach, expect, test } from 'vitest';
import { DEMO_GENBANK } from '../src/data/demo-genbank.ts';
import { buildHudModel } from '../src/data/hud-model.ts';
import { REFERENCE_SCENARIO } from '../src/harness/scenario.ts';
import { computeLayout } from '../src/layout/layout.ts';
import { renderHud } from '../src/hud/render-hud.ts';
import { bindInteractions } from '../src/hud/interactions.ts';
import { uiFromModel, type HudUiState } from '../src/hud/ui-state.ts';

const model = buildHudModel(DEMO_GENBANK, REFERENCE_SCENARIO);
const layout = computeLayout({ width: 1920, height: 1080 });

interface Call { method: string; args: unknown[] }
const calls: Call[] = [];
const stub = new Proxy({}, { get: (_target, key) => (...args: unknown[]) => { calls.push({ method: String(key), args }); } }) as never;

let host: HTMLDivElement;
let ui: HudUiState;
const repaints: number[] = [];
const settingsPatches: unknown[] = [];
const settingsPersistence: Array<boolean | undefined> = [];
let importCalls = 0;

function mount(): void {
  document.body.innerHTML = '';
  host = document.createElement('div');
  document.body.appendChild(host);
  renderHud(host, { model, layout, locale: 'en', ui });
  bindInteractions({
    root: host, controller: stub, getUi: () => ui, setUi: patch => { ui = { ...ui, ...patch }; }, repaint: () => { repaints.push(1); },
    setSettings: (patch, persist) => { settingsPatches.push(patch); settingsPersistence.push(persist); },
    importFiles: () => { importCalls++; },
  });
}

function change(selector: string, value: string): void {
  const node = host.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
  if (!node) throw new Error('missing ' + selector);
  node.value = value;
  node.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
  calls.length = 0; repaints.length = 0; settingsPatches.length = 0; settingsPersistence.length = 0; importCalls = 0;
  ui = { ...uiFromModel(model), consoleOpen: true };
  mount();
});

test('the console renders one interactive control per supported action', () => {
  for (const control of ['console-close', 'record', 'focus', 'focus-go', 'detail', 'context', 'travel-speed', 'rotation-speed', 'orf-enabled', 'orf-table', 'orf-min-length']) {
    expect(host.querySelectorAll('[data-control="' + control + '"]').length, control).toBeGreaterThan(0);
  }
  const ring = host.querySelector('svg[data-bp-map="ring"]');
  expect(ring?.getAttribute('data-record-length')).toBe(String(model.lengthBp));
});

test('feature rows and enzyme rows carry real ids from the snapshot', () => {
  const row = host.querySelector<HTMLElement>('.feature-row[data-feature-id]');
  expect(row).not.toBeNull();
  const id = row!.getAttribute('data-feature-id')!;
  const enzyme = host.querySelector('.enz-table__row[data-restriction-id]');
  expect(enzyme).not.toBeNull();
  (row as unknown as HTMLElement).click();
  expect(calls.at(-1)?.method).toBe('selectFeature');
  expect(calls.at(-1)?.args[0]).toBe(id);
  (enzyme as HTMLElement).click();
  expect(calls.at(-1)?.method).toBe('selectRestriction');
});

test('an edited field is clamped and submitted as an integer position', () => {
  change('[data-control="focus"]', '2');
  host.querySelector<HTMLButtonElement>('[data-control="focus-go"]')!.click();
  expect(calls.at(-1)).toEqual({ method: 'seek', args: [1] });
  change('[data-control="detail"]', '999');
  expect(calls.at(-1)).toEqual({ method: 'setWindows', args: [112, model.context.lengthBp] });
  change('[data-control="travel-speed"]', '240');
  expect(calls.at(-1)).toEqual({ method: 'setTravelSpeed', args: [240] });
});

test('ORF switches use the analysis path and never invent the fixed v1 length', () => {
  const toggle = host.querySelector<HTMLInputElement>('[data-control="orf-enabled"]')!;
  toggle.checked = true;
  toggle.dispatchEvent(new Event('change', { bubbles: true }));
  expect(calls.at(-1)).toEqual({ method: 'setAnalysis', args: [{ orfEnabled: true }] });
  expect(host.querySelector<HTMLInputElement>('[data-control="orf-min-length"]')!.disabled).toBe(true);
});

test('keyboard seeks stay inside the record and never wrap a linear record', () => {
  host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(calls.at(-1)).toEqual({ method: 'seek', args: [ui.focusBp + 1] });
  host.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  expect(calls.at(-1)).toEqual({ method: 'seek', args: [model.lengthBp - 1] });
  host.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  expect(calls.at(-1)?.method).toBe('setPlaying');
});

test('the console close control updates the host state instead of the snapshot', () => {
  host.querySelector<HTMLButtonElement>('[data-control="console-close"]')!.click();
  expect(ui.consoleOpen).toBe(false);
  expect(repaints.length).toBeGreaterThan(0);
});


test('the settings panel is one data-setting path to the host', () => {
  expect(host.querySelector('[data-section="settings"]')).not.toBeNull();
  expect(host.querySelector<HTMLButtonElement>('[data-control="import-files"]')!.disabled).toBe(false);
  change('[data-setting="travelBpPerSecond"]', '0');
  expect(settingsPatches.at(-1)).toEqual({ travelBpPerSecond: 0 });
  const auto = host.querySelector<HTMLInputElement>('[data-setting="autoTravel"]')!;
  auto.checked = false;
  auto.dispatchEvent(new Event('change', { bubbles: true }));
  expect(settingsPatches.at(-1)).toEqual({ autoTravel: false });
});

test('color preview survives scientific commits and saves once when the picker commits', () => {
  const color = host.querySelector<HTMLInputElement>('[data-setting="primaryColor"]')!;
  color.focus(); color.value = '#ed769b';
  color.dispatchEvent(new Event('input', { bubbles:true }));
  expect(settingsPatches.at(-1)).toEqual({ primaryColor:'#ed769b' });
  expect(settingsPersistence.at(-1)).toBe(false);
  // Native picker focus may move away before change; old settings still arrive.
  color.blur();
  renderHud(host, { model, layout, locale:'en', ui });
  expect(host.querySelector('[data-setting="primaryColor"]')).toBe(color);
  expect(color.value).toBe('#ed769b');
  color.dispatchEvent(new Event('change', { bubbles:true }));
  expect(settingsPatches).toHaveLength(2);
  expect(settingsPatches.at(-1)).toEqual({ primaryColor:'#ed769b' });
  expect(settingsPersistence.at(-1)).toBeUndefined();
  renderHud(host, { model, layout, locale:'en', ui:{ ...ui,settings:{ ...ui.settings,primaryColor:'#ed769b' } } });
  expect(color.value).toBe('#ed769b');
});

test.each(['controller','renderer','bridge'])('import stays disabled for %s without native capability', role => {
  ui = { ...ui, nativeAvailable:false,hostRole:role };mount();
  const disabled = host.querySelector<HTMLButtonElement>('[data-control="import-files"]')!;
  expect(disabled.disabled).toBe(true);
  disabled.click();
  expect(importCalls).toBe(0);
});

test.each([{hostRole:'browser',nativeAvailable:false},{hostRole:'we',nativeAvailable:false},{hostRole:'controller',nativeAvailable:true}])('import uses the supported $hostRole picker', capabilities=>{
  ui={...ui,...capabilities};mount();
  const button=host.querySelector<HTMLButtonElement>('[data-control="import-files"]')!;
  expect(button.disabled).toBe(false);button.click();expect(importCalls).toBe(1);
});
test('the linear overview really is linear and keeps every coordinate finite', () => {
  const unannotated = buildHudModel('>seq1\n' + 'ACGT'.repeat(250) + '\n', { ...REFERENCE_SCENARIO, fixtureId: 'fixture-unannotated-400', focusBp: 10, detailWindowBp: 56, contextWindowBp: 512 }, { fileName: 'linear.fasta', sourceId: 't07-linear' });
  const linearLayout = computeLayout({ width: 1920, height: 1080 });
  document.body.innerHTML = '';
  const second = document.createElement('div');
  document.body.appendChild(second);
  renderHud(second, { model: unannotated, layout: linearLayout, locale: 'en', ui: { ...uiFromModel(unannotated), consoleOpen: true } });
  const map = second.querySelector('svg[data-bp-map="linear"]');
  expect(map).not.toBeNull();
  expect(second.querySelector('svg[data-bp-map="ring"]')).toBeNull();
  for (const node of second.querySelectorAll('svg *')) {
    for (const attr of ['x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'd']) {
      const value = node.getAttribute(attr);
      if (value === null || attr === 'd') continue;
      expect(Number.isFinite(Number(value)), attr).toBe(true);
    }
  }
});
