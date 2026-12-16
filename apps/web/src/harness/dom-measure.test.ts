// @vitest-environment jsdom
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { computeLayout } from '../layout/layout.ts';
import { renderHud } from '../hud/render-hud.ts';
import { buildHudModel } from '../data/hud-model.ts';
import { DEMO_GENBANK } from '../data/demo-genbank.ts';
import { REFERENCE_SCENARIO } from './scenario.ts';
import { measureDom, measureFonts, FONT_FAMILIES } from './dom-measure.ts';

function renderAt(width: number, height: number) {
  const host = document.createElement('div');
  document.body.append(host);
  const model = buildHudModel(DEMO_GENBANK, REFERENCE_SCENARIO);
  const layout = computeLayout({ width, height });
  renderHud(host, { model, layout, locale: 'en' });
  return { host, layout, model };
}

test('measureDom reports every region, the real rung count and no false overflow', () => {
  const { host, layout, model } = renderAt(1920, 1080);
  const dom = measureDom(host, layout);
  assert.equal(dom.regionCount, 18);
  assert.deepEqual(dom.overflowing, []);
  assert.deepEqual(dom.clippedText, []);
  assert.equal(dom.baseCount, model.detail.lengthBp);
  assert.equal(dom.rulerLabels.length, 5);
  const main = dom.regions['MAIN'];
  assert.ok(main);
  assert.equal(main.width, Math.round(layout.regions.MAIN.width));
});

test('measureDom flags a missing region instead of skipping it', () => {
  const { host, layout } = renderAt(1920, 1080);
  host.querySelector('[data-region="LOWER_STATS"]')?.remove();
  const dom = measureDom(host, layout);
  assert.deepEqual(dom.overflowing, ['LOWER_STATS']);
  const stats = dom.regions['LOWER_STATS'];
  assert.ok(stats);
  assert.equal(stats.overflowX, true);
});

test('measureFonts reports each shipped family', () => {
  const report = measureFonts(document, FONT_FAMILIES);
  assert.equal(report.families.length, 3);
  assert.equal(typeof report.ready, 'boolean');
});
