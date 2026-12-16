/** Real, animated distribution entry: import feedback, label density and ruler motion. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve, chromium, bundleSha } from './release-browser-lib.mjs';
import { repo } from './release-files.mjs';

const out = join(repo, process.env.DNAWALL_FEEDBACK_OUT ?? 'reports/preview-feedback-fix-2026-11-04/evidence');
mkdirSync(out, { recursive: true });
const observe = process.argv.includes('--observe');
const { server, origin } = await serve();
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const results = { bundleSha, checks: [], errors: [] };
const check = (name, actual, expected = true) => {
  results.checks.push({ name, actual, expected });
  console.log(name + ': ' + JSON.stringify(actual));
  if (!observe) assert.deepEqual(actual, expected, name);
};
try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 } });
  page.on('pageerror', error => results.errors.push(String(error)));
  await page.goto(origin + '/preview/index.html');
  await page.waitForSelector('.helix-callout');
  check('ordinary-entry-no-test-hook', await page.evaluate(() => typeof window.__DNAWALL_TEST__), 'undefined');
  await page.click('[data-control="console-open"]');
  const pick = async files => {
    const chooser = page.waitForEvent('filechooser');
    await page.click('[data-control="import-files"]');
    await (await chooser).setFiles(files);
  };
  const revision = () => page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-dataset-revision');
  const original = await revision();
  await pick(join(repo, 'tests/fixtures/demo/pbr322-j01749.1.gb'));
  await page.waitForFunction(old => document.querySelector('[data-region="MAIN_TITLE"]').dataset.datasetRevision !== old, original);
  check('same-sample-import-changes-revision', await revision() !== original);
  check('same-sample-import-has-success-feedback', await page.locator('[data-import-status="success"]').count() > 0);
  if (!observe) {
    check('import-summary-includes-file-and-length', await page.locator('[data-import-status="success"]').textContent().then(text => text.includes('pbr322-j01749.1.gb') && text.includes('4,361 bp')));
    await page.selectOption('[data-setting="locale"]', 'zh-CN');
    check('chinese-import-summary', await page.locator('[data-import-status="success"]').textContent().then(text => text.includes('已导入') && text.includes('1 条记录')));
    await page.screenshot({ path: join(out, 'import-success-zh.png') });
    await page.selectOption('[data-setting="locale"]', 'en');
  }
  await page.locator('[data-motion="pause"]').click();
  const counts = {};
  for (const density of ['low', 'standard', 'high']) {
    await page.selectOption('[data-setting="labelDensity"]', density);
    counts[density] = await page.locator('[data-helix-view="main"] .helix-callout:visible').count();
    await page.keyboard.press('Escape');
    await page.screenshot({ path: join(out, 'density-' + density + '.png') });
    await page.click('[data-control="console-open"]');
  }
  results.counts = counts;
  check('density-changes-main-information-labels', counts.low < counts.standard && counts.standard < counts.high);
  await page.locator('[data-motion="pause"]').click();
  await page.keyboard.press('Escape');
  results.motion = await page.evaluate(async () => {
    const frames = [], notices = [];
    const began = performance.now();
    let previous = began;
    const observer = new MutationObserver(() => {
      const notice = document.getElementById('connection-status');
      if (notice?.textContent) notices.push({ at: performance.now() - began, text: notice.textContent });
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    const result = await new Promise(resolve => {
      function frame(now) {
        const mark = document.querySelector('.ruler__mark');
        const label = mark?.dataset.rulerTick;
        const x = mark ? mark.getBoundingClientRect().x : null;
        frames.push({ t: now - began, dt: now - previous, label, x }); previous = now;
        if (now - began < 2400) requestAnimationFrame(frame);
        else resolve({ frames, notices });
      }
      requestAnimationFrame(frame);
    });
    observer.disconnect(); return result;
  });
  check('normal-travel-does-not-flash-loading', results.motion.notices.filter(n => /Loading|加载中/.test(n.text)).length, 0);
  const pairs = results.motion.frames.slice(1).map((frame, i) => ({ frame, prior: results.motion.frames[i] }))
    .filter(({ frame, prior }) => frame.t > 400 && frame.label === prior.label && frame.dt < 60);
  check('ruler-moves-between-scientific-commits', pairs.filter(({ frame, prior }) => Math.abs(frame.x - prior.x) > .01).length / pairs.length > .8);
  await page.click('[data-control="console-open"]');
  if (!observe) {
    await page.locator('[data-motion="pause"]').click();
    const beforePause = await page.locator('.ruler__marks').evaluate(node => ({ x: node.getBoundingClientRect().x, animations: node.getAnimations().filter(a => a.playState === 'running').length }));
    await page.waitForTimeout(400);
    check('manual-pause-stops-ruler-animation', await page.locator('.ruler__marks').evaluate(node => node.getAnimations().filter(a => a.playState === 'running').length), 0);
    check('manual-pause-keeps-ruler-still', Math.abs(await page.locator('.ruler__marks').evaluate(node => node.getBoundingClientRect().x) - beforePause.x) < .01);
    await page.selectOption('[data-setting="locale"]', 'zh-CN');
    const zhCounts = {};
    for (const density of ['low', 'standard', 'high']) {
      await page.selectOption('[data-setting="labelDensity"]', density);
      zhCounts[density] = await page.locator('[data-helix-view="main"] .helix-callout:visible').count();
      await page.keyboard.press('Escape');
      await page.screenshot({ path: join(out, 'density-' + density + '-zh.png') });
      await page.click('[data-control="console-open"]');
    }
    results.zhCounts = zhCounts;
    check('chinese-density-changes-main-labels', zhCounts.low < zhCounts.standard && zhCounts.standard < zhCounts.high);
    await page.selectOption('[data-setting="locale"]', 'en');
  }
  const imported = await revision();
  await pick([{ name: 'broken.gb', mimeType: 'text/plain', buffer: Buffer.from('LOCUS INVALID\n') }]);
  await page.waitForSelector('.ctl-row--warn');
  check('failed-import-retains-previous-dataset', await revision(), imported);
  check('failed-import-visible', await page.locator('[data-import-status="error"]').count() > 0);
  const chooser = page.waitForEvent('filechooser');
  await page.click('[data-control="import-files"]'); await (await chooser).setFiles([]);
  check('cancel-retains-dataset', await revision(), imported);
  if (!observe) {
    await pick([{ name: 'different.fa', mimeType: 'text/plain', buffer: Buffer.from('>DIFFERENT_RECORD\n' + 'ACGT'.repeat(40) + '\n') }]);
    await page.waitForFunction(() => document.querySelector('.record__name')?.textContent === 'DIFFERENT_RECORD');
    check('different-input-updates-main-view', await revision() !== imported);
    check('different-input-summary-length', await page.locator('[data-import-status="success"]').textContent().then(text => text.includes('160 bp')));
    const different = await revision();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.record__name')?.textContent === 'DIFFERENT_RECORD');
    check('refresh-restores-imported-dataset', await revision(), different);

    // Delay only real query replies to model a slow worker. The browser still
    // parses and calculates in its production Worker; automatic travel is off.
    const slow = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    slow.on('pageerror', error => results.errors.push(String(error)));
    await slow.addInitScript(() => {
      localStorage.setItem('genome-wallpaper.preview-settings.v1', JSON.stringify({ schemaVersion: 1, autoTravel: false }));
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        delayed = new Set();
        postMessage(request, ...args) { if (request.operation === 'queryWindow') this.delayed.add(request.requestId); return super.postMessage(request, ...args); }
        addEventListener(type, listener, options) {
          if (type !== 'message') return super.addEventListener(type, listener, options);
          return super.addEventListener(type, event => {
            const deliver = () => typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
            const reply = event.data.transport === 'snapshot-v1' ? event.data.reply : event.data;
            if (this.delayed.has(reply.requestId)) setTimeout(deliver, 500); else deliver();
          }, options);
        }
      };
    });
    await slow.goto(origin + '/preview/index.html'); await slow.waitForSelector('.base');
    await slow.click('[data-control="console-open"]');
    await slow.locator('[data-control="focus"]').fill('500'); await slow.click('[data-control="focus-go"]');
    await slow.waitForFunction(() => document.getElementById('connection-status')?.textContent === 'Loading…');
    check('slow-query-shows-loading', true);
    await slow.waitForFunction(() => document.querySelector('.main-title__focus')?.textContent.includes('500'));
    await slow.waitForFunction(() => !document.getElementById('connection-status')?.textContent);
    check('slow-query-clears-loading-after-commit', true);
    await slow.close();
  }
  check('no-browser-errors', results.errors.length, 0);
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close(); await new Promise(resolve => server.close(resolve));
}
