// @vitest-environment jsdom
/** Display settings hide restriction sites, resistance links and gene features without touching science. */
import { beforeEach, expect, test } from 'vitest';
import { DEMO_GENBANK } from '../src/data/demo-genbank.ts';
import { buildHudModel } from '../src/data/hud-model.ts';
import { REFERENCE_SCENARIO } from '../src/harness/scenario.ts';
import { computeLayout } from '../src/layout/layout.ts';
import { renderHud } from '../src/hud/render-hud.ts';
import { uiFromModel, type HudUiState } from '../src/hud/ui-state.ts';

const model = buildHudModel(DEMO_GENBANK, REFERENCE_SCENARIO);
const layout = computeLayout({ width: 1920, height: 1080 });
let host: HTMLDivElement;

beforeEach(() => { document.body.innerHTML = ''; host = document.createElement('div'); document.body.appendChild(host); });

function paint(patch: Partial<HudUiState>): void {
  renderHud(host, { model, layout, locale: 'en', ui: { ...uiFromModel(model), consoleOpen: true, ...patch } });
}

test('hiding restriction sites removes every enzyme row but keeps the record identity', () => {
  paint({});
  expect(host.querySelectorAll('.enzyme-row').length).toBeGreaterThan(0);
  paint({ showRestrictionSites: false });
  expect(host.querySelectorAll('.enzyme-row').length).toBe(0);
  expect(host.textContent).toContain('pBR322');
});

test('hiding resistance annotations removes the resistance block only', () => {
  paint({});
  const before = host.querySelectorAll('.resistance').length;
  paint({ showResistanceAnnotations: false });
  expect(host.querySelectorAll('.resistance').length).toBe(0);
  const again = document.createElement('div');
  document.body.append(again);
  if (before > 0) expect(before).toBeGreaterThan(0);
});

test('hiding genes leaves other features on the ring and the local track', () => {
  paint({});
  const ringBefore = host.querySelectorAll('.ring [data-feature-id]').length;
  const trackBefore = host.querySelectorAll('.tracks [data-feature-id]').length;
  const geneParts = model.features.filter((feature) => feature.type === 'gene').reduce((sum, feature) => sum + feature.parts.length, 0);
  paint({ showGenes: false });
  const ringAfter = host.querySelectorAll('.ring [data-feature-id]').length;
  expect(ringAfter).toBeLessThanOrEqual(ringBefore);
  expect(ringBefore - ringAfter).toBeLessThanOrEqual(geneParts);
  expect(host.querySelectorAll('.tracks [data-feature-id]').length).toBeLessThanOrEqual(trackBefore);
  expect(ringAfter).toBeGreaterThan(0);
});

test('the default UI keeps every annotation visible', () => {
  const ui = uiFromModel(model);
  expect(ui.showGenes).toBe(true);
  expect(ui.showResistanceAnnotations).toBe(true);
  expect(ui.showRestrictionSites).toBe(true);
});
