/** Regression for ordinary animated index.html; no capture hooks or frozen scenes. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { homedir } from 'node:os';

const repo = resolve(import.meta.dirname, '..');
const out = resolve(repo, process.env.DNAWALL_LIVE_CONTROLS_OUT ?? 'reports/live-controls-fix-2026-11-03/evidence/browser'); mkdirSync(out, { recursive: true });
let playwright;
for (const base of [join(repo, 'package.json'), process.env.DNAWALL_PLAYWRIGHT_BASE, join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')].filter(Boolean)) {
  try { playwright = createRequire(base)('playwright'); break; } catch {}
}
if (!playwright) throw Error('PLAYWRIGHT_UNAVAILABLE');
const { chromium } = playwright;
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const packaged = url.pathname.startsWith('/native/');
  const root = join(repo, packaged ? 'dist/we' : '.tools/web-js');
  const file = resolve(root, '.' + (packaged ? url.pathname.slice(7) : url.pathname));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }); res.end(readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [], checks = [];
const check = (name, actual, expected = true) => { assert.deepEqual(actual, expected, name); checks.push({ name, status: 'PASS', actual }); console.log('PASS ' + name); };
const save = (name, value) => writeFileSync(join(out, name + '.json'), JSON.stringify(value, null, 2));
async function ready(page, path = '/index.html') {
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(origin + path); await page.waitForSelector('.header__action');
  await page.waitForFunction(() => document.querySelectorAll('.base').length > 0);
  check(path + '-no-test-hook', await page.evaluate(() => typeof window.__DNAWALL_TEST__), 'undefined');
}
async function open(page) {
  await page.click('[data-control="console-open"]', { delay: 250 });
  check('slow-pointer-click-opens-dashboard', await page.locator('dialog').evaluate(node => node.open));
}
async function pick(page, setting, value) {
  const field = page.locator(`[data-setting="${setting}"]`);
  await field.click();
  await field.press('Home');
  const values = await field.locator('option').evaluateAll(options => options.map(option => option.value));
  for (let i = 0; i < values.indexOf(value); i++) await field.press('ArrowDown');
  await page.waitForTimeout(250); // The native dropdown must survive several scientific commits.
  await field.press('Enter');
  await page.waitForTimeout(180);
  check('keyboard-dropdown-' + setting, await field.inputValue(), value);
}
async function scroll(page, label) {
  const rect = await page.locator('dialog').boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height * .65);
  await page.mouse.wheel(0, 430); await page.waitForTimeout(450);
  const first = await page.locator('dialog').evaluate(node => node.scrollTop);
  await page.waitForTimeout(700);
  const last = await page.locator('dialog').evaluate(node => node.scrollTop);
  save(label + '-scroll-debug', await page.locator('dialog').evaluate(node => ({ scrollTop: node.scrollTop, height: node.clientHeight, scrollHeight: node.scrollHeight, style: getComputedStyle(node).cssText, overflow: getComputedStyle(node).overflow, rect: node.getBoundingClientRect().toJSON() })));
  await page.screenshot({ path: join(out, label + '-wheel.png') });
  check(label + '-wheel-scrolls', first > 20);
  check(label + '-scroll-is-retained', Math.abs(last - first) < 2);
  return { first, last };
}
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await ready(page);
  check('two-header-actions', await page.locator('.header button').count(), 2);
  check('no-motion-buttons-on-scene', await page.locator('.scene [data-motion]').count(), 0);
  await page.click('[data-control="locale-toggle"]', { delay: 250 });
  check('live-chinese-switch', await page.getAttribute('html', 'lang'), 'zh-CN');
  await page.click('[data-control="locale-toggle"]', { delay: 250 });
  check('live-english-switch', await page.getAttribute('html', 'lang'), 'en');
  await open(page);
  await page.evaluate(() => { window.dialogBefore = document.querySelector('dialog'); window.fpsBefore = document.querySelector('[data-setting="targetFps"]'); });
  await pick(page, 'targetFps', '60'); await pick(page, 'quality', 'high');
  check('preview-settings-persist', await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('genome-wallpaper.preview-settings.v1')); return [s.targetFps, s.quality]; }), [60, 'high']);
  const scrolling = await scroll(page, 'animated-preview');
  await page.screenshot({ path: join(out, 'browser-dashboard-scrolled.png') });
  await page.locator('[data-control="focus"]').fill('1234');
  await page.waitForTimeout(700);
  check('draft-coordinate-survives-travel', await page.locator('[data-control="focus"]').inputValue(), '1234');
  await page.click('[data-control="focus-go"]', { delay: 250 });
  await page.waitForFunction(() => document.querySelector('.main-title__focus').textContent.includes('1,234'));
  check('coordinate-jump-commits', true);
  await page.locator('[data-motion="pause"]').click();
  check('pause-all-pressed', await page.locator('[data-motion="pause"]').getAttribute('aria-pressed'), 'true');
  const pausedFocus = await page.locator('.main-title__focus').textContent(); await page.waitForTimeout(550);
  check('pause-freezes-focus', await page.locator('.main-title__focus').textContent(), pausedFocus);
  await page.locator('[data-motion="pause"]').click();
  await page.locator('[data-motion="rotation"]').click();
  check('rotation-toggle', await page.locator('[data-motion="rotation"]').getAttribute('aria-pressed'), 'false');
  await page.locator('[data-motion="rotation"]').click();
  await page.locator('[data-motion="travel"]').click();
  if (await page.locator('[data-motion="travel"]').getAttribute('aria-pressed') !== 'true') await page.locator('[data-motion="travel"]').click();
  check('modal-and-select-remain-connected', await page.evaluate(() => window.dialogBefore === document.querySelector('dialog') && window.fpsBefore === document.querySelector('[data-setting="targetFps"]')));
  await page.keyboard.press('Escape');
  check('escape-closes-dashboard', await page.locator('dialog').evaluate(node => !node.open));
  const samples = await page.evaluate(() => new Promise(resolve => {
    const marks = [...document.querySelectorAll('.ruler__mark')]; const mark = marks[Math.floor(marks.length * .7)];
    const started = performance.now(), frames = [];
    function sample(now) {
      frames.push({ time: now - started, x: new DOMMatrix(getComputedStyle(mark).transform).m41, focus: document.querySelector('[data-region="MAIN_RULER"]').dataset.focusBp, connected: mark.isConnected });
      if (now - started < 800) requestAnimationFrame(sample); else resolve(frames);
    }
    requestAnimationFrame(sample);
  }));
  const uniqueX = new Set(samples.map(s => s.x.toFixed(3))).size, uniqueFocus = new Set(samples.map(s => s.focus)).size;
  check('ruler-moves-between-science-commits', uniqueX > uniqueFocus + 5);
  check('ruler-tick-remains-connected', samples.every(s => s.connected));
  save('ruler-frames', { uniqueX, uniqueFocus, samples }); save('browser-scroll', scrolling);
  await page.screenshot({ path: join(out, 'browser-two-actions.png') });

  const native = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await native.addInitScript(({ bytesBase64, byteLength }) => {
    const listeners = new Set(); let manifest;
    let settings = { schemaVersion: 1, autoTravel: true, travelBpPerSecond: 12 };
    window.nativeMessages = [];
    const emit = data => listeners.forEach(listener => listener({ data: { schemaVersion: 1, ...data } }));
    window.chrome = { ...window.chrome, webview: {
      addEventListener: (_, listener) => { listeners.add(listener); setTimeout(() => emit({ type: 'hostState', payload: { role: 'controller', displayId: 'live-test', nativeAvailable: true, settings } }), 0); },
      removeEventListener: (_, listener) => listeners.delete(listener),
      postMessage: message => { window.nativeMessages.push(message); setTimeout(() => {
        const p = message.payload; let result = {};
        if (message.type === 'selectFiles') result = { selectionId: 'pbr322-selection', files: [{ sourceFileId: 'live-pbr322', displayName: 'pbr322-j01749.1.gb', byteLength }] };
        if (message.type === 'readSourceChunk') result = { offset: p.offset, bytesBase64, eof: true };
        if (message.type === 'beginImport') { manifest = p.manifest; result = { importSessionId: 'live-import', entries: manifest.entries.map((entry, i) => ({ entryId: String(i), path: entry.path })) }; }
        if (message.type === 'writeImportChunk') { const length = atob(p.bytesBase64).length; result = { acceptedBytes: length, nextOffset: p.offset + length }; }
        if (message.type === 'commitImport') result = { status: 'committed', datasetId: manifest.dataset.datasetId, datasetRevision: manifest.dataset.datasetRevision };
        if (message.type === 'saveSettings') { settings = { ...settings, ...p.patch }; result = settings; }
        emit({ id: message.id, ok: true, result });
      }, 20); },
    } };
  }, { bytesBase64: readFileSync(join(repo, 'tests/fixtures/demo/pbr322-j01749.1.gb')).toString('base64'), byteLength: statSync(join(repo, 'tests/fixtures/demo/pbr322-j01749.1.gb')).size });
  await ready(native, '/native/index.html'); await open(native);
  await native.evaluate(() => { window.importDialog = document.querySelector('dialog'); });
  for (let i = 0; i < 2; i++) {
    await native.click('[data-control="import-files"]');
    await native.waitForFunction(count => window.nativeMessages.filter(m => m.type === 'releaseSelection').length >= count, i + 1);
    const importedRevision = await native.evaluate(() => window.nativeMessages.filter(m => m.type === 'beginImport').at(-1).payload.manifest.dataset.datasetRevision);
    await native.waitForFunction(revision => document.querySelector('[data-region="MAIN_TITLE"]').dataset.datasetRevision === revision, importedRevision);
    check('import-' + i + '-new-dataset-displayed', await native.locator('.console__status').textContent().then(text => !text.includes('ERROR')));
    await pick(native, 'targetFps', i === 0 ? '15' : '60');
    await pick(native, 'quality', i === 0 ? 'low' : 'high');
    await native.waitForTimeout(300);
    check('import-' + i + '-settings-save-acknowledged', await native.evaluate(() => window.nativeMessages.some(m => m.type === 'saveSettings')));
    const saves = await native.evaluate(() => window.nativeMessages.filter(m => m.type === 'saveSettings').length);
    const color = native.locator('[data-setting="primaryColor"]');
    const chosen = i === 0 ? '#ed769b' : '#a3dc79';
    await color.evaluate((node, value) => { node.focus(); node.value = value; node.dispatchEvent(new Event('input', { bubbles:true })); }, chosen);
    await native.waitForTimeout(600);
    check('import-' + i + '-color-draft-survives-travel', await color.inputValue(), chosen);
    check('import-' + i + '-color-preview-does-not-write', await native.evaluate(() => window.nativeMessages.filter(m => m.type === 'saveSettings').length), saves);
    await color.dispatchEvent('change'); await native.waitForTimeout(250);
    check('import-' + i + '-color-commits-once', await native.evaluate(() => window.nativeMessages.filter(m => m.type === 'saveSettings').length), saves+1);
    check('import-' + i + '-color-remains-after-host-ack', await color.inputValue(), chosen);
    await scroll(native, 'import-' + i);
    // Bring the import button back into view using the real wheel.
    const rect = await native.locator('dialog').boundingBox();
    await native.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await native.mouse.wheel(0, -2000); await native.waitForTimeout(300);
  }
  check('import-keeps-modal-node', await native.evaluate(() => window.importDialog === document.querySelector('dialog')));
  check('import-used-real-worker-package-transaction', await native.evaluate(() => window.nativeMessages.filter(m => m.type === 'writeImportChunk').length > 2));
  await pick(native, 'locale', 'zh-CN'); check('imported-page-chinese', await native.getAttribute('html', 'lang'), 'zh-CN');
  await native.screenshot({ path: join(out, 'native-mock-imported-dashboard.png') });
  save('native-mock-messages', await native.evaluate(() => window.nativeMessages.map(m => ({ type: m.type, payload: m.type === 'writeImportChunk' ? { ...m.payload, bytesBase64: '[omitted]' } : m.payload }))));
  check('no-page-errors', errors, []);
} finally {
  save('results', { checks, errors, hostScope: 'Real Edge + production index + Worker; native bridge explicitly simulated. Actual Windows GUI evidence is separate.' });
  await browser.close(); server.close();
}
