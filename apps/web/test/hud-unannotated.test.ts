// @vitest-environment jsdom
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { buildHudModel } from '../src/data/hud-model.ts';
import { REFERENCE_SCENARIO } from '../src/harness/scenario.ts';
import { computeLayout } from '../src/layout/layout.ts';
import { renderHud } from '../src/hud/render-hud.ts';
import { STRINGS } from '../src/hud/i18n.ts';
import { renderGlobalOverviewLinear } from '../src/hud/render-controls.ts';

const FASTA = '>unannotated test record\n' + 'ACGT'.repeat(100) + '\n';

test('20Mb global overview bounds DOM by display width and retains coordinate mapping', () => {
  const model = buildHudModel(FASTA, REFERENCE_SCENARIO, { fileName: 'test.fa' });
  const overview = renderGlobalOverviewLinear({ ...model, lengthBp: 20_000_000 }, STRINGS.en, 320, 70);
  const labels = [...overview.querySelectorAll('.overview__tick')];
  assert.ok(labels.length >= 2 && labels.length <= 4);
  assert.deepEqual(labels.map(label => label.textContent), ['1', '10,000,001']);
  assert.equal(overview.getAttribute('data-record-length'), '20000000');
  assert.equal(overview.getAttribute('data-window-length'), '20000000');
  assert.ok(overview.querySelectorAll('*').length < 50);
});

test('unannotated FASTA: real statistics, no invented genes or resistance', () => {
  const model = buildHudModel(FASTA, REFERENCE_SCENARIO, {
    fileName: 'unannotated.fasta',
    sourceId: 'test-fasta',
  });
  assert.equal(model.lengthBp, 400);
  assert.equal(model.sourceFormat, 'fasta');
  assert.equal(model.annotation.annotationStatus, 'notProvided');
  assert.equal(model.resistance.length, 0);
  assert.equal(model.cds, null);
  assert.equal(model.topology, 'unknown');
  const counts = model.composition.counts;
  assert.equal(counts.lengthBp, 400);
  assert.equal(counts.a + counts.c + counts.g + counts.t + counts.ambiguous, 400);

  const host = document.createElement('div');
  renderHud(host, { model, layout: computeLayout({ width: 1920, height: 1080 }), locale: 'en' });
  const text = host.textContent ?? '';
  assert.ok(text.includes(STRINGS.en.noAnnotation), text.slice(0, 600));
  assert.ok(!/ampR|kanamycin|tetracycline|bla/i.test(text), text.slice(0, 600));
  assert.equal(host.querySelector('[data-metric="FEAT"] .metric__value')?.textContent, '—');
  assert.equal(host.querySelectorAll('.viz-codon, .viz-residue, .viz-resistance').length, 0);
  // Enzyme sites are computed from sequence, not annotation, and stay visible.
  assert.ok(text.includes('EcoRI'));
});
