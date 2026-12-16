import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** These are explicitly simulated hosts using the real browser and app bundle. */
export async function captureHosts({ serve, repoRoot }) {
  const out = join(repoRoot, 'reports/review-07-08-2026-11-03/evidence/host-browser'); mkdirSync(out, { recursive: true });
  let playwright;
  for (const base of [join(repoRoot, 'package.json'), process.env.DNAWALL_PLAYWRIGHT_BASE, join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')].filter(Boolean)) {
    try { playwright = createRequire(base)('playwright'); break; } catch {}
  }
  if (!playwright) throw Error('PLAYWRIGHT_UNAVAILABLE');
  const { server, port } = await serve(new Map(), out);
  const browser = await playwright.chromium.launch({ channel: 'msedge', headless: true });
  const results = [], errors = [];
  let productionServer;
  const save = (name, value) => writeFileSync(join(out, name + '.json'), JSON.stringify(value, null, 2) + '\n');
  const check = (id, actual, expected) => { assert.deepEqual(actual, expected); results.push({ id, status: 'PASS' }); console.log('PASS ' + id); };
  try {
    const native = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    native.on('pageerror', error => errors.push(String(error)));
    await native.addInitScript(() => {
      const listeners = new Set(); window.__nativeMessages = [];
      window.__hostEmit = data => listeners.forEach(listener => listener({ data: { schemaVersion: 1, ...data } }));
      window.chrome = { ...window.chrome, webview: {
        addEventListener: (_, listener) => { listeners.add(listener); setTimeout(() => window.__hostEmit({ type: 'hostState', payload: { role: 'controller', displayId: 'screen-0', nativeAvailable: true, settings: { schemaVersion: 1, autoTravel: false, travelBpPerSecond: 35 } } }), 0); },
        removeEventListener: (_, listener) => listeners.delete(listener),
        postMessage: message => { window.__nativeMessages.push({ ...message, at: performance.now() }); setTimeout(() => {
          if (message.type === 'saveSettings') window.__hostEmit({ id: message.id, ok: true, result: { schemaVersion: 1, autoTravel: false, ...message.payload.patch } });
          else if (message.type === 'selectFiles') window.__hostEmit({ id: message.id, ok: true, result: { selectionId: null, files: [] } });
          else window.__hostEmit({ id: message.id, ok: true, result: {} });
        }, 10); },
      } };
    });
    await native.goto(`http://127.0.0.1:${port}/capture.html`);
    await native.waitForFunction(() => window.__DNAWALL_TEST__?.view());
    check('native-host-saved-speed-used-at-bootstrap', await native.evaluate(() => window.__DNAWALL_TEST__.live().travelBpPerSecond), 35);
    await native.evaluate(() => window.__DNAWALL_TEST__.updateSettings({ quality: 'high' }));
    check('persist-false-does-not-send-native-save', await native.evaluate(() => window.__nativeMessages.filter(message => message.type === 'saveSettings').length), 0);
    await native.click('[data-control="console-open"]');
    await native.locator('[data-setting="quality"]').selectOption('low');
    await native.waitForFunction(() => window.__nativeMessages.some(message => message.type === 'saveSettings'));
    check('native-settings-save-targets-actual-display', await native.evaluate(() => window.__nativeMessages.find(message => message.type === 'saveSettings').payload.displayId), 'screen-0');
    const before = await native.evaluate(() => window.__DNAWALL_TEST__.view());
    await native.click('[data-control="import-files"]'); await native.waitForTimeout(100);
    check('native-dialog-cancel-keeps-old-view', await native.evaluate(() => window.__DNAWALL_TEST__.view()), before);
    await native.click('[data-control="console-close"]');
    await native.evaluate(() => window.__DNAWALL_TEST__.dispatch.seek(200));
    check('manual-navigation-forwarded-to-native', await native.evaluate(() => window.__nativeMessages.filter(message => message.type === 'navigate').at(-1).payload.focusBp), 200);
    await native.evaluate(() => { window.__hostEmit({ type: 'pause', payload: { isPaused: true, reason: 'manual' } }); window.__hostEmit({ type: 'pause', payload: { isPaused: true, reason: 'host' } }); window.__hostEmit({ type: 'pause', payload: { isPaused: false, reason: 'manual' } }); });
    check('native-overlapping-pause-reasons', await native.evaluate(() => window.__DNAWALL_TEST__.helix.capture().motion.pauseReasons), ['native:host']);
    await native.evaluate(() => window.__hostEmit({ type: 'pause', payload: { isPaused: false, reason: 'host' } }));
    check('native-resume-keeps-user-travel-off', await native.evaluate(() => window.__DNAWALL_TEST__.live().playing), false);
    save('native-mock-messages', await native.evaluate(() => window.__nativeMessages));

    const we = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    we.on('pageerror', error => errors.push(String(error)));
    await we.route('**/capture.html', async route => { const response = await route.fetch(); await route.fulfill({ response, body: (await response.text()).replace('<html', '<html data-host="we"') }); });
    await we.addInitScript(() => { localStorage.setItem('genome-wallpaper.preview-settings.v1', JSON.stringify({ schemaVersion: 1, locale: 'zh-CN' })); });
    await we.goto(`http://127.0.0.1:${port}/capture.html`); await we.waitForFunction(() => window.__DNAWALL_TEST__?.view());
    check('packaged-we-marker-ignores-browser-preview-settings', await we.evaluate(() => window.__DNAWALL_TEST__.settings().locale), 'en');
    await we.evaluate(() => window.wallpaperPropertyListener.applyUserProperties({ autotravel: { value: false }, travelspeed: { value: 0 }, rotationspeed: { value: 0 }, primarycolor: { value: '1 0 0.5' } }));
    const weState = await we.evaluate(() => ({ settings: window.__DNAWALL_TEST__.settings(), options: window.__DNAWALL_TEST__.helix.capture().options }));
    check('we-real-listener-zero-false', [weState.settings.autoTravel, weState.settings.travelBpPerSecond, weState.settings.rotationDegPerSecond], [false, 0, 0]);
    check('we-color-reaches-DNA-renderer', weState.options.primaryColor, '#ff0080');
    await we.evaluate(() => { window.wallpaperPropertyListener.setPaused(true); });
    check('we-pause-stops-own-raf', await we.evaluate(() => window.__DNAWALL_TEST__.helix.capture().motion.rafScheduled), false);
    await we.evaluate(() => { window.wallpaperPropertyListener.setPaused(false); });
    check('we-resume-keeps-travel-preference', await we.evaluate(() => window.__DNAWALL_TEST__.live().playing), false);

    // Load the exact packaged index/resources without opting into capture hooks.
    const packaged = await serve(new Map(), out, join(repoRoot, 'dist/we'));
    productionServer = packaged.server;
    const production = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    production.on('pageerror', error => errors.push(String(error)));
    await production.addInitScript(() => localStorage.setItem('genome-wallpaper.preview-settings.v1', JSON.stringify({ schemaVersion: 1, locale: 'zh-CN' })));
    await production.goto(`http://127.0.0.1:${packaged.port}/index.html?capture=should-not-enable-hooks`);
    await production.waitForFunction(() => document.querySelectorAll('[data-region]').length === 18 && document.querySelectorAll('.base').length > 0);
    const packagedState = await production.evaluate(() => ({ host: document.documentElement.dataset.host, locale: document.documentElement.lang, testHook: typeof window.__DNAWALL_TEST__, sequenceGlyphs: document.querySelectorAll('.base').length, webgl: [...document.querySelectorAll('canvas')].some(canvas => !!canvas.getContext('webgl2')) }));
    check('packaged-we-index-offline-worker-webgl-no-debug-entry', [packagedState.host, packagedState.locale, packagedState.testHook, packagedState.sequenceGlyphs > 0, packagedState.webgl], ['we', 'en', 'undefined', true, true]);
    await production.evaluate(() => window.wallpaperPropertyListener.setPaused(true));
    await production.screenshot({ path: join(out, 'packaged-we.png') });
    save('packaged-we', packagedState);

    // Real fetch/Worker with intercepted HTTP responses, including host restart.
    const bridge = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    bridge.on('pageerror', error => errors.push(String(error)));
    const endpoint = 'http://127.0.0.1:32080/v1/' + 'a'.repeat(64) + '/';
    let instance = 'mock-instance-1', seq = 1, focus = 99, activeRecord = 'bridge-a', online = true;
    const summaries = ['bridge-a', 'bridge-b'].map(id => ({ id, name: id, accession: null, lengthBp: 400, molecule: 'DNA', topology: 'circular', topologySource: 'imported', strandedness: 'unknown', annotationStatus: 'notProvided', sourceFileIds: ['mock-source'] }));
    const manifest = { schemaVersion: 1, datasetId: 'mock-dataset', datasetRevision: 'mock-revision', createdAtUtc: '2026-11-03T00:00:00Z', title: 'SIMULATED BRIDGE', sourceFiles: [{ id: 'mock-source', displayName: 'SIMULATED.fasta', format: 'fasta', byteLength: 800, sha256: '0'.repeat(64) }], records: summaries, importerVersion: 'mock', algorithmVersions: {}, diagnosticSummary: { info: 0, warning: 0, error: 0 }, capabilities: { sequence: true, features: true, statisticsTiles: true, navigationState: true } };
    await bridge.route(endpoint + '**', async route => {
      if (!online) return route.abort('failed');
      const url = new URL(route.request().url()), name = url.pathname.split('/').at(-1), recordId = url.searchParams.get('recordId') ?? activeRecord;
      const headers = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'X-DNAWALL-Dataset-Revision,X-DNAWALL-Record-Id,X-DNAWALL-Start,X-DNAWALL-End', 'content-type': 'application/json' };
      let body;
      if (name === 'state') body = { schemaVersion: 1, bridgeInstanceId: instance, stateRevision: seq, datasetId: manifest.datasetId, datasetRevision: manifest.datasetRevision, status: 'ready', navigation: { navCommandSeq: seq, datasetRevision: manifest.datasetRevision, recordId: activeRecord, focusBp: focus, selectedFeatureId: null, selectedRestrictionId: null, pauseTravel: true } };
      else if (name === 'manifest') body = manifest;
      else if (name === 'sequence') {
        const start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'));
        return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'application/octet-stream', 'x-dnawall-dataset-revision': manifest.datasetRevision, 'x-dnawall-record-id': recordId, 'x-dnawall-start': String(start), 'x-dnawall-end': String(end) }, body: Buffer.from((recordId === 'bridge-a' ? 'ACGT'.repeat(100) : 'TGCA'.repeat(100)).slice(start, end)) });
      } else if (name === 'features') body = { schemaVersion: 1, datasetRevision: manifest.datasetRevision, recordId, total: 0, offset: 0, limit: 256, items: [] };
      else if (name === 'tiles') body = { schemaVersion: 1, datasetRevision: manifest.datasetRevision, recordId, level: 0, tileIndex: 0, binSizeBp: 256, bins: [] };
      else throw Error('Unexpected endpoint ' + name);
      await route.fulfill({ status: 200, headers, body: JSON.stringify(body) });
    });
    await bridge.goto(`http://127.0.0.1:${port}/capture.html?bridge=${encodeURIComponent(endpoint)}`);
    try {
      await bridge.waitForFunction(() => window.__DNAWALL_TEST__?.view()?.recordId === 'bridge-a');
    } catch (error) {
      save('bridge-bootstrap-failure', await bridge.evaluate(() => ({ bridge: window.__DNAWALL_TEST__?.bridge(), text: document.body.innerText, actions: window.__DNAWALL_TEST__?.actions() })));
      throw error;
    }
    check('bridge-manifest-exposes-all-records', await bridge.evaluate(() => window.__DNAWALL_TEST__.model().records.length), 2);
    await bridge.evaluate(() => window.__DNAWALL_TEST__.dispatch.selectRecord('bridge-b'));
    check('bridge-record-switch-loads-missing-worker-record', await bridge.evaluate(() => window.__DNAWALL_TEST__.view().recordId), 'bridge-b');
    activeRecord = 'bridge-b'; seq = 2; focus = 120;
    await bridge.waitForFunction(() => window.__DNAWALL_TEST__.view()?.focusBp === 120);
    online = false;
    await bridge.waitForFunction(() => window.__DNAWALL_TEST__.bridge()?.status === 'disconnected');
    check('disconnect-retains-dataset-and-focus', await bridge.evaluate(() => [window.__DNAWALL_TEST__.view().datasetRevision, window.__DNAWALL_TEST__.view().focusBp]), ['mock-revision', 120]);
    online = true; instance = 'mock-instance-2'; seq = 1; focus = 220;
    await bridge.waitForFunction(() => window.__DNAWALL_TEST__.view()?.focusBp === 220, null, { timeout: 15000 });
    check('bridge-restart-new-instance-seq-one-applies', await bridge.evaluate(() => window.__DNAWALL_TEST__.view().focusBp), 220);
    save('bridge-retained-state', await bridge.evaluate(() => ({ bridge: window.__DNAWALL_TEST__.bridge(), view: window.__DNAWALL_TEST__.view() })));
    assert.deepEqual(errors, []);
    save('results', { passed: true, note: 'Real Edge/app/Worker; native, WE and bridge hosts explicitly simulated. This is not desktop or WE acceptance.', browser: browser.version(), results, errors });
  } catch (error) { save('results', { passed: false, results, errors, failure: String(error.stack ?? error) }); throw error; }
  finally { await browser.close(); if (productionServer) await new Promise(resolve => productionServer.close(resolve)); await new Promise(resolve => server.close(resolve)); }
}
