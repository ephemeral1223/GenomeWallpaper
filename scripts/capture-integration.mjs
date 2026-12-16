import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DEMO_GENBANK } from '../apps/web/src/data/demo-genbank.ts';

/** Real Edge, shipped bundles, real Worker/IndexedDB; mock hosts are labelled. */
export async function captureIntegration({ serve, repoRoot }) {
  const runId = (process.env.DNAWALL_CAPTURE_RUN ?? new Date().toISOString().replace(/[:.]/g, '-')).replace(/[^0-9A-Za-z-]/g, '');
  const out = join(repoRoot, 'reports/review-07-08-2026-11-03/evidence', runId);
  mkdirSync(out, { recursive: true });
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(repoRoot, '.tools/playwright-browsers');
  let playwright;
  for (const base of [join(repoRoot, 'package.json'), process.env.DNAWALL_PLAYWRIGHT_BASE, join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')].filter(Boolean)) {
    try { playwright = createRequire(base)('playwright'); break; } catch {}
  }
  if (!playwright) throw Error('PLAYWRIGHT_UNAVAILABLE');
  const { server, port } = await serve(new Map(), out);
  const browser = await playwright.chromium.launch({ channel: 'msedge', headless: true });
  const errors = [], results = [];
  const save = (name, value) => writeFileSync(join(out, name + '.json'), JSON.stringify(value, null, 2) + '\n');
  const check = (id, fn) => { fn(); results.push({ id, status: 'PASS' }); console.log('PASS ' + id); };
  const baseScenario = { fixtureId: 'pbr322-j01749.1', recordId: 'SYNPBR322', focusBp: 99, detailWindowBp: 56, contextWindowBp: 2048, cameraPreset: 'front', cameraAngleRad: 0, timeMs: 0, seed: 1701, locale: 'en', viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 } };
  const contexts = [];
  const pageFor = async (video = false) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, ...(video ? { recordVideo: { dir: out, size: { width: 1920, height: 1080 } } } : {}) });
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.stack ?? error.message));
    await page.goto(`http://127.0.0.1:${port}/capture.html`);
    await page.waitForFunction(() => !!window.__DNAWALL_TEST__);
    await page.evaluate(scenario => window.__DNAWALL_TEST__.setScenario(scenario), baseScenario);
    await page.evaluate(() => window.__DNAWALL_TEST__.awaitReady());
    assert.notEqual(await page.getAttribute('html', 'data-loading'), 'true');
    assert.notEqual(await page.locator('#connection-status').textContent(), 'Loading…');
    return { context, page };
  };
  const sample = page => page.evaluate(() => {
    const h = window.__DNAWALL_TEST__, view = h.view(), model = h.model(), helix = h.helix.capture();
    return { now: performance.now(), view, live: h.live(), sequence: model.detail.sequence, domSequence: [...document.querySelectorAll('.base')].map(node => node.textContent).join(''),
      panels: [...document.querySelectorAll('[data-region]')].map(node => ({ region: node.dataset.region, datasetRevision: node.dataset.datasetRevision, recordId: node.dataset.recordId, focusBp: Number(node.dataset.focusBp), viewRevision: Number(node.dataset.viewRevision) })),
      helix: { angle: helix.cameraAngleRad, time: helix.styleTimeMs, datasetRevision: helix.geometry.datasetRevision, recordId: helix.geometry.recordId, focusBp: helix.geometry.focusBp, viewRevision: helix.geometry.viewRevision, sequence: helix.geometry.bases.map(base => base.reference).join(''), resources: helix.resources, motion: helix.motion },
      composition: model.composition, context: model.context, annotation: model.annotation };
  });
  const synchronized = state => {
    assert.equal(state.panels.length, 18);
    for (const panel of [...state.panels, state.helix]) {
      for (const key of ['datasetRevision', 'recordId', 'focusBp', 'viewRevision']) assert.equal(panel[key], state.view[key], `${panel.region ?? 'helix'}.${key}`);
    }
    assert.equal(state.helix.sequence, state.sequence);
    assert.equal(state.domSequence, state.sequence);
  };
  const shot = async (page, name) => {
    await page.evaluate(async () => { const h = window.__DNAWALL_TEST__; h.helix.pause('e2e-shot', true); await h.dispatch.setPlaying(h.live().playing); });
    await page.evaluate(() => window.__DNAWALL_TEST__.awaitReady());
    assert.notEqual(await page.getAttribute('html', 'data-loading'), 'true');
    assert.notEqual(await page.locator('#connection-status').textContent(), 'Loading…');
    const state = await page.evaluate(stem => window.__DNAWALL_TEST__.captureState(stem), name);
    assert.equal(state.dom.document.overflowX, false); assert.equal(state.dom.document.overflowY, false);
    assert.equal(state.dom.clippedText.length, 0, JSON.stringify(state.dom.clippedText));
    assert.equal(state.render.backend, 'webgl2');
    save(name, state); await page.screenshot({ path: join(out, name + '.png') });
    await page.evaluate(() => window.__DNAWALL_TEST__.helix.pause('e2e-shot', false));
  };
  try {
    const { page } = await pageFor();
    synchronized(await sample(page));
    await shot(page, 'baseline');
    // Native DOM clicks, key events and pointer drags use the production ingress.
    await page.click('[data-control="console-open"]');
    await page.fill('[data-control="focus"]', '501'); await page.click('[data-control="focus-go"]');
    await page.waitForFunction(() => window.__DNAWALL_TEST__.view().focusBp === 500);
    const coordinateState = await sample(page);
    check('coordinate-input-and-all-panel-identities', () => synchronized(coordinateState));
    const beforeInvalid = await page.evaluate(() => window.__DNAWALL_TEST__.view());
    await page.fill('[data-control="focus"]', '999999'); await page.click('[data-control="focus-go"]');
    const invalid = await page.locator('[data-control="focus"]').evaluate(node => ({ valid: node.checkValidity(), message: node.validationMessage }));
    assert.equal(invalid.valid, false); assert.ok(invalid.message);
    assert.deepEqual(await page.evaluate(() => window.__DNAWALL_TEST__.view()), beforeInvalid);
    results.push({ id: 'invalid-coordinate-keeps-committed-view', status: 'PASS' });
    await page.fill('[data-control="focus"]', '501');
    await page.click('[data-control="console-close"]');
    const feature = await page.evaluate(() => { const node = document.querySelector('.ring__feature[data-feature-id]'); return node?.getAttribute('data-feature-id'); });
    assert.ok(feature);
    const point = await page.locator('.ring__feature[data-feature-id]').first().evaluate(node => { const p = node.getPointAtLength(node.getTotalLength() / 2); const transformed = new DOMPoint(p.x, p.y).matrixTransform(node.getScreenCTM()); return { x: transformed.x, y: transformed.y }; });
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => window.__DNAWALL_TEST__.view().selectedFeatureId !== null);
    synchronized(await sample(page));
    const selected = await page.evaluate(() => window.__DNAWALL_TEST__.view());
    await page.click('[data-control="console-open"]');
    const featureRows = page.locator('.feature-row[data-feature-id="' + selected.selectedFeatureId + '"]');
    if (await featureRows.count()) {
      await featureRows.first().click();
      await page.waitForTimeout(150);
      assert.equal((await page.evaluate(() => window.__DNAWALL_TEST__.view())).focusBp, selected.focusBp);
    }
    await page.click('[data-control="console-close"]');
    const map = await page.locator('svg[data-bp-map="ring"]').boundingBox(); assert.ok(map);
    await page.mouse.move(map.x + map.width / 2, map.y + 12); await page.mouse.down();
    for (const fraction of [.2, .4, .6, .8]) { await page.mouse.move(map.x + map.width * fraction, map.y + map.height * .75); await page.waitForTimeout(140); }
    await page.mouse.up();
    await page.waitForTimeout(250);
    const actions = await page.evaluate(() => window.__DNAWALL_TEST__.actions());
    assert.ok(actions.filter(action => action.action === 'seek').length >= 5);
    synchronized(await sample(page)); save('interaction-actions', actions);
    results.push({ id: 'feature-selection-and-drag-across-repaints', status: 'PASS' });
    await page.evaluate(async () => { const h = window.__DNAWALL_TEST__; await h.dispatch.setPlaying(false); h.updateSettings({ autoTravel: false }); h.updateSettings({ autoTravel: true }); });
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.live().playing), true);
    await page.evaluate(() => window.__DNAWALL_TEST__.helix.run({ rotation: false, travel: false }));
    await page.click('[data-control="console-open"]');
    await page.click('[data-motion="travel"]');
    save('travel-toggle-first', await sample(page));
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.live().playing), true);
    await page.click('[data-motion="travel"]');
    save('travel-toggle-second', await sample(page));
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.live().playing), false);
    await page.click('[data-control="console-close"]');
    await page.evaluate(() => { const h = window.__DNAWALL_TEST__; h.helix.pause('manual', true); h.helix.pause('host', true); h.helix.pause('manual', false); });
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.helix.capture().motion.rafScheduled), false);
    await page.evaluate(() => window.__DNAWALL_TEST__.helix.pause('host', false));
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.live().playing), false);
    results.push({ id: 'travel-controls-settings-and-overlapping-pauses', status: 'PASS' });
    await page.evaluate(() => { const h = window.__DNAWALL_TEST__; h.updateSettings({ primaryColor: '#e070a0', quality: 'low', labelDensity: 'high' }); });
    await shot(page, 'settings-color-low');
    // Actual parser/worker path for multi-record and scientific boundary fixtures.
    const sources = [{ sourceFileId: 'e2e-boundaries', displayName: 'SYNTHETIC-boundaries.fasta', bytes: '>linear-a\nACGTACGTACGT\n>unknown-n\nNNNNNNNNNNNN\n>short\nACG\n' }];
    await page.evaluate(sources => window.__DNAWALL_TEST__.setSources(sources), sources);
    const records = await page.evaluate(() => window.__DNAWALL_TEST__.model().records);
    assert.equal(records.length, 3);
    for (const record of records) {
      await page.evaluate(id => window.__DNAWALL_TEST__.dispatch.selectRecord(id), record.id);
      await page.evaluate(async () => { const h = window.__DNAWALL_TEST__; await h.dispatch.seek(0); await h.dispatch.setPlaying(true); await h.dispatch.travel(100); });
      const state = await sample(page); synchronized(state);
      assert.equal(state.view.focusBp, record.lengthBp - 1); assert.equal(state.live.playing, false);
    }
    await shot(page, 'short-unannotated');
    results.push({ id: 'multi-record-linear-allN-short-no-wrap', status: 'PASS' });
    // Three recorded dynamic paths, sampled atomically inside the real page.
    for (const mode of process.argv.includes('--skip-motion') ? [] : ['rotation', 'travel', 'combined']) {
      console.log('Recording ' + mode);
      const { context, page: moving } = await pageFor(true);
      await moving.evaluate(async ({ scenario, mode }) => {
        const h = window.__DNAWALL_TEST__; await h.setScenario({ ...scenario, focusBp: mode === 'travel' ? 4300 : 99 });
        await h.dispatch.setTravelSpeed(12); h.helix.run({ rotation: mode !== 'travel', travel: mode !== 'rotation' });
      }, { scenario: baseScenario, mode });
      const timeline = [], started = performance.now();
      for (let i = 0; i <= 60; i++) {
        if (mode === 'combined' && i === 28) await moving.evaluate(() => window.__DNAWALL_TEST__.helix.pause('manual', true));
        if (mode === 'combined' && i === 32) await moving.evaluate(() => window.__DNAWALL_TEST__.helix.pause('manual', false));
        const state = await sample(moving); synchronized(state); timeline.push(state);
        if (i < 60) await moving.waitForTimeout(Math.max(0, started + (i + 1) * 250 - performance.now()));
      }
      await moving.evaluate(() => window.__DNAWALL_TEST__.helix.pause('capture', true));
      const first = timeline[0], last = timeline.at(-1);
      const elapsed = (last.helix.time - first.helix.time) / 1000;
      if (mode === 'rotation') {
        assert.ok(timeline.every(state => state.view.viewRevision === first.view.viewRevision && state.view.focusBp === first.view.focusBp));
        assert.deepEqual(last.context, first.context);
      } else {
        const distance = (last.live.focusBp - first.live.focusBp + 4361) % 4361;
        assert.ok(Math.abs(distance - elapsed * 12) <= 3, `${mode}: ${distance}bp over ${elapsed}s`);
        assert.ok(new Set(timeline.map(state => state.view.focusBp)).size > 20);
        if (mode === 'travel') assert.ok(timeline.some((state, i) => i && state.view.focusBp < timeline[i - 1].view.focusBp));
      }
      if (mode === 'combined') {
        assert.equal(timeline[29].live.focusBp, timeline[30].live.focusBp);
        assert.equal(timeline[29].helix.angle, timeline[30].helix.angle);
      }
      if (mode === 'travel') assert.equal(last.helix.angle, first.helix.angle);
      else assert.ok(Math.abs(last.helix.angle - first.helix.angle - elapsed * 24 * Math.PI / 180) < .001);
      save(mode + '-timeline', { source: 'actual browser performance clock and visible DOM/renderer', samples: timeline });
      const video = moving.video(); await context.close(); await video.saveAs(join(out, mode + '-15s.webm'));
      assert.ok(readFileSync(join(out, mode + '-15s.webm')).length > 5000);
      results.push({ id: mode + '-15s-video-and-scientific-synchronization', status: 'PASS' });
    }
    // 200k real imported features: bounded overview nodes, conserved logical count.
    console.log('Importing 200k features');
    const dense = DEMO_GENBANK.replace(/^FEATURES[\s\S]*?(?=^ORIGIN)/m, 'FEATURES             Location/Qualifiers\n' + Array.from({ length: 200_000 }, (_, i) => `     misc_feature    ${i % 4200 + 1}..${i % 4200 + 50}\n                     /label="SYNTHETIC_dense_${i}_long_label"`).join('\n') + '\n');
    await page.evaluate(text => window.__DNAWALL_TEST__.setSources([{ sourceFileId: 'synthetic-200k', displayName: 'SYNTHETIC-200k.gb', bytes: text }]), dense);
    const scale = await page.evaluate(() => { const model = window.__DNAWALL_TEST__.model(), ring = document.querySelector('svg.ring'); const expectedContext = model.features.filter(feature => feature.type !== 'source' && feature.parts.some(part => model.context.intervals.some(iv => part.start < iv.end && part.end > iv.start))).length; return { count: model.features.filter(feature => feature.type !== 'source').length, total: Number(ring.dataset.featureTotal), binned: [...ring.querySelectorAll('[data-feature-count]')].reduce((sum, node) => sum + Number(node.dataset.featureCount), 0), missing: Number(ring.dataset.featureWithoutLocation), nodes: ring.querySelectorAll('*').length, heap: performance.memory?.usedJSHeapSize, contextTotal: model.contextFeatureTotal, expectedContext, contextBinCounts: model.contextBins.map(bin => bin.featureCount) }; });
    assert.equal(scale.count, 200_000); assert.equal(scale.total, scale.count); assert.equal(scale.binned + scale.missing, scale.count); assert.ok(scale.nodes < 1000);
    assert.equal(scale.contextTotal, scale.expectedContext); assert.ok(Math.max(...scale.contextBinCounts) > 1000);
    save('dense-200k-counts', scale); await shot(page, 'dense-200k');
    results.push({ id: '200k-imported-features-conserved-bounded-overview', status: 'PASS' });
    assert.deepEqual(errors, []);
    save('results', { browser: browser.version(), host: 'Edge browser; WE/native desktop not exercised', passed: true, results, errors });
    console.log(`integration ${results.length} PASS -> ${out}`);
  } catch (error) {
    save('results', { passed: false, results, errors, failure: String(error.stack ?? error) });
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    await browser.close(); await new Promise(resolve => server.close(resolve));
  }
}
