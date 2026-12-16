import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DEMO_GENBANK } from '../apps/web/src/data/demo-genbank.ts';

export async function captureReviewEdges({ serve, repoRoot }) {
  const out = join(repoRoot, 'reports/review-07-08-2026-11-03/evidence/browser-edges');
  mkdirSync(out, { recursive: true });
  let playwright;
  for (const base of [join(repoRoot, 'package.json'), join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')]) {
    try { playwright = createRequire(base)('playwright'); break; } catch {}
  }
  if (!playwright) throw Error('PLAYWRIGHT_UNAVAILABLE');
  const { server, port } = await serve(new Map(), out);
  const browser = await playwright.chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const results = [], errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const save = (name, data) => writeFileSync(join(out, name + '.json'), JSON.stringify(data, null, 2) + '\n');
  try {
    await page.addInitScript(() => {
      const OriginalWorker = window.Worker;
      window.__workerDeliveryLog = [];
      window.Worker = class extends OriginalWorker {
        requests = new Map(); wrappers = new WeakMap();
        postMessage(message, ...args) {
          if (message?.operation === 'queryWindow') {
            this.requests.set(message.requestId, { delay: window.__delayNextQuery ?? 0, focus: message.payload.state.focusBp, recordId: message.payload.state.recordId, analysis: message.payload.analysisRevision });
            window.__delayNextQuery = 0;
          }
          return super.postMessage(message, ...args);
        }
        addEventListener(type, listener, options) {
          if (type !== 'message') return super.addEventListener(type, listener, options);
          const wrapped = event => {
            const request = this.requests.get(event.data.requestId);
            const deliver = () => {
              if (request) window.__workerDeliveryLog.push({ at: performance.now(), stage: 'delivered', ...request });
              if (typeof listener === 'function') listener.call(this, event); else listener.handleEvent(event);
            };
            if (request?.delay && event.data.status === 'success') {
              window.__workerDeliveryLog.push({ at: performance.now(), stage: 'held', ...request });
              setTimeout(deliver, request.delay);
            } else deliver();
          };
          this.wrappers.set(listener, wrapped);
          return super.addEventListener(type, wrapped, options);
        }
        removeEventListener(type, listener, options) { return super.removeEventListener(type, this.wrappers.get(listener) ?? listener, options); }
      };
    });
    await page.goto(`http://127.0.0.1:${port}/capture.html`);
    await page.waitForFunction(() => window.__DNAWALL_TEST__?.view());
    await page.evaluate(async () => { const h = window.__DNAWALL_TEST__; await h.dispatch.setPlaying(false); await h.dispatch.seek(10); window.__delayNextQuery = 450; window.__oldSeek = h.dispatch.seek(100); });
    await page.waitForFunction(() => window.__workerDeliveryLog.some(item => item.stage === 'held' && item.focus === 100));
    await page.evaluate(() => { window.__latestSeek = window.__DNAWALL_TEST__.dispatch.seek(200); });
    const samples = [];
    for (let i = 0; i < 14; i++) {
      samples.push(await page.evaluate(() => {
        const h = window.__DNAWALL_TEST__, v = h.view(), m = h.model();
        return { at: performance.now(), view: v, textSequence: [...document.querySelectorAll('.base')].map(node => node.textContent).join(''), sequence: m.detail.sequence, panels: [...document.querySelectorAll('[data-region]')].map(node => ({ recordId: node.dataset.recordId, focusBp: Number(node.dataset.focusBp), viewRevision: Number(node.dataset.viewRevision) })) };
      }));
      await page.waitForTimeout(50);
    }
    await page.evaluate(() => Promise.all([window.__oldSeek, window.__latestSeek]));
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.view().focusBp), 200);
    assert.ok(samples.every(sample => sample.view.focusBp === 10 || sample.view.focusBp === 200));
    for (const sample of samples) {
      assert.equal(sample.textSequence, sample.sequence); assert.equal(sample.panels.length, 18);
      for (const panel of sample.panels) for (const key of ['recordId', 'focusBp', 'viewRevision']) assert.equal(panel[key], sample.view[key]);
    }
    save('delayed-real-worker', { samples, deliveries: await page.evaluate(() => window.__workerDeliveryLog) });
    results.push('real-worker-delayed-response-keeps-complete-old-frame-then-latest-frame');

    const before = await page.evaluate(() => ({ annotation: window.__DNAWALL_TEST__.model().annotation, view: window.__DNAWALL_TEST__.view() }));
    await page.evaluate(() => { window.__delayNextQuery = 450; window.__oldAnalysis = window.__DNAWALL_TEST__.dispatch.setAnalysis({ orfEnabled: true, orfTableId: 1 }); });
    await page.waitForFunction(() => window.__workerDeliveryLog.some(item => item.stage === 'held' && item.focus === 200));
    await page.evaluate(async () => { const h = window.__DNAWALL_TEST__; window.__latestAnalysis = h.dispatch.setAnalysis({ orfTableId: 11 }); await Promise.all([window.__oldAnalysis, window.__latestAnalysis]); });
    const enabled = await page.evaluate(() => ({ orfs: window.__DNAWALL_TEST__.model().orfs, annotation: window.__DNAWALL_TEST__.model().annotation, view: window.__DNAWALL_TEST__.view(), options: window.__DNAWALL_TEST__.ui().orf }));
    assert.equal(enabled.orfs.status, 'ready'); assert.equal(enabled.options.orfTableId, 11);
    assert.ok(enabled.orfs.value.candidates.every(candidate => candidate.tableId === 11 && candidate.evidence === 'candidate'));
    assert.deepEqual(enabled.annotation, before.annotation); assert.equal(enabled.view.viewRevision, before.view.viewRevision);
    await page.evaluate(() => window.__DNAWALL_TEST__.dispatch.setAnalysis({ orfEnabled: false }));
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.model().orfs.reasonCode), 'ORF_DISABLED');
    save('orf-analysis', { before, enabled }); results.push('orf-late-analysis-table-11-candidates-do-not-change-imported-counts');

    const oldView = await page.evaluate(() => window.__DNAWALL_TEST__.view());
    await assert.rejects(page.evaluate(() => window.__DNAWALL_TEST__.setSources([{ sourceFileId: 'bad', displayName: 'invalid.fasta', bytes: '>bad\n12345\n' }])));
    assert.deepEqual(await page.evaluate(() => window.__DNAWALL_TEST__.view()), oldView);
    results.push('actual-parser-import-failure-preserves-committed-frame');

    const label = '<img src=x onerror=window.__injected=1>';
    const text = DEMO_GENBANK.replace(/^FEATURES[\s\S]*?(?=^ORIGIN)/m,
      `FEATURES             Location/Qualifiers\n     gene            complement(join(4301..4361,1..40))\n                     /label="${label}"\n                     /note="SYNTHETIC negative origin-spanning annotation"\n`);
    await page.evaluate(text => window.__DNAWALL_TEST__.setSources([{ sourceFileId: 'safe-text', displayName: 'SYNTHETIC-negative-origin.gb', bytes: text }]), text);
    const id = await page.evaluate(() => window.__DNAWALL_TEST__.model().features.find(feature => feature.type === 'gene').id);
    await page.evaluate(id => window.__DNAWALL_TEST__.dispatch.selectFeature(id), id);
    assert.equal(await page.evaluate(() => window.__DNAWALL_TEST__.view().focusBp), 39);
    assert.equal(await page.evaluate(() => window.__injected ?? null), null);
    assert.equal(await page.locator('img[src="x"]').count(), 0);
    assert.ok((await page.locator('body').innerText()).includes(label));
    await page.screenshot({ path: join(out, 'negative-origin-safe-text.png') });
    save('negative-origin-safe-text', await page.evaluate(() => ({ view: window.__DNAWALL_TEST__.view(), current: window.__DNAWALL_TEST__.model().currentFeature, state: window.__DNAWALL_TEST__.captureState('negative-origin-safe-text') })));
    results.push('negative-origin-parts-and-source-text-render-without-html-execution');
    assert.deepEqual(errors, []);
    save('results', { passed: true, browser: browser.version(), results, errors });
    console.log('browser edges ' + results.length + ' PASS');
  } catch (error) { save('results', { passed: false, results, errors, failure: String(error.stack ?? error) }); throw error; }
  finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
