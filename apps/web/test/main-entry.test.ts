// @vitest-environment jsdom
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
vi.mock('../src/client/worker-client.ts', async importOriginal => {
  const original = await importOriginal<typeof import('../src/client/worker-client.ts')>();
  const { InProcessWorker } = await import('./in-process-worker.ts');
  return { ...original, createBrowserWorker: () => new InProcessWorker() };
});

test('production page keeps the test hook private and widens ultrawide windows', async () => {
  document.documentElement.removeAttribute('data-capture');
  document.body.innerHTML = '<div id="app"></div>';
  const main = await import('../src/main.ts');
  await main.renderViewport(3440, 1440, 'en');

  // T05-08: importing the shipped entry point must not publish the harness.
  assert.equal((window as unknown as Record<string, unknown>).__DNAWALL_TEST__, undefined);

  // interface-contracts §ViewState: 3440×1440 is auto 75 bp, never a fixed 56.
  assert.equal(main.currentModel().detail.lengthBp, 75);
  assert.equal(document.querySelectorAll('.base').length, 75);
  await main.renderViewport(5120, 1440, 'en');
  assert.equal(main.currentModel().detail.lengthBp, 112);
  await main.renderViewport(1920, 1080, 'en');
  assert.equal(main.currentModel().detail.lengthBp, 56);

  main.installTestHook();
  const hook = (window as unknown as { __DNAWALL_TEST__: { locale: () => string } }).__DNAWALL_TEST__;
  assert.ok(hook);
  assert.equal(hook.locale(), 'en');
});

test('the unannotated fixture is a separate, honestly labelled data source', async () => {
  document.documentElement.removeAttribute('data-capture');
  document.body.innerHTML = '<div id="app"></div>';
  const main = await import('../src/main.ts');

  assert.equal(main.datasetFrom('').key, 'demo-pbr322');
  assert.equal(main.datasetFrom('?dataset=unannotated').key, 'fixture-unannotated-400');

  // The module keeps its own root; re-attach it after replacing the document body.
  await main.mount(document.getElementById('app') as HTMLElement, 'en');
  await main.setDataset('fixture-unannotated-400');
  const model = main.currentModel();
  assert.equal(model.lengthBp, 400);
  assert.equal(model.sourceFile, 'unannotated-400.fasta');
  assert.equal(model.annotation.annotationStatus, 'notProvided');
  assert.equal(model.featureCount, 0);
  assert.equal(model.demoLabel, null);

  // A 400 bp record still gets the full 56 bp reference window at 1920×1080.
  await main.renderViewport(1920, 1080, 'en');
  assert.equal(main.currentModel().detail.lengthBp, 56);
  assert.equal(document.querySelectorAll('.base').length, 56);
  assert.equal(main.currentDatasetKey(), 'fixture-unannotated-400');

  await main.setDataset('demo-pbr322');
  assert.equal(main.currentModel().lengthBp, 4361);
});

test('saved settings drive the scientific windows and view revision', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const main = await import('../src/main.ts');
  await main.mount(document.getElementById('app') as HTMLElement, 'en');
  main.installTestHook();
  const hook = (window as unknown as { __DNAWALL_TEST__: { view: () => { viewRevision: number; detailWindowBp: number; contextWindowBp: number } | null; updateSettings: (patch: Record<string, unknown>) => void } }).__DNAWALL_TEST__;
  const before = hook.view()!;
  hook.updateSettings({ detailSizing: 'fixed', detailWindowBp: 40, contextWindowBp: 1000 });
  await new Promise(resolve => setTimeout(resolve, 350));
  const after = hook.view()!;
  assert.equal(after.detailWindowBp, 40);
  assert.equal(after.contextWindowBp, 1000);
  assert.ok(after.viewRevision > before.viewRevision);
  assert.equal(main.currentModel().detail.lengthBp, 40);
});
