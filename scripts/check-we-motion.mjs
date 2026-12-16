/** Real Edge/Worker/WebGL checks. WE callbacks are simulated; actual CEF acceptance is separate. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve, chromium, bundleSha } from './release-browser-lib.mjs';
import { repo } from './release-files.mjs';

const out = join(repo, 'reports/we-motion-2026-11-05/evidence/browser');
mkdirSync(out, { recursive: true });
const result = { scope: 'Real Edge production WE entry, File API, IndexedDB, shared Worker and WebGL; WE callbacks simulated. Not actual WE.', bundleSha, checks: [], errors: [], measurements: {} };
const check = (name, actual, expected = true) => { result.checks.push({ name, actual, expected }); assert.deepEqual(actual, expected, name); console.log('PASS ' + name); };
const { server, origin } = await serve();
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', error => result.errors.push(String(error)));
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.addInitScript(() => {
    const create=document.createElement.bind(document);
    document.createElement=function(tag,...args){if(String(tag).toLowerCase()==='dialog')throw Error('NATIVE_DIALOG_ELEMENT_USED');return create(tag,...args);};
    Object.defineProperty(HTMLElement.prototype,'inert',{configurable:true,set(){throw Error('INERT_USED');},get(){return false;}});
    window.__programFocusCalls=0;
    const focus=HTMLElement.prototype.focus;
    HTMLElement.prototype.focus=function(...args){window.__programFocusCalls++;return focus.apply(this,args);};
    HTMLDialogElement.prototype.showModal = function () { throw Error('NATIVE_MODAL_MUST_NOT_BE_USED'); };
    HTMLDialogElement.prototype.close = function () { throw Error('NATIVE_CLOSE_MUST_NOT_BE_USED'); };
  });
  await page.goto(origin + '/we/index.html');
  await page.waitForSelector('.helix-callout');
  check('production-has-no-test-hook', await page.evaluate(() => typeof window.__DNAWALL_TEST__), 'undefined');
  check('only-two-header-buttons', await page.locator('.header button').count(), 2);
  await page.click('[data-control="console-open"]', { delay: 220 });
  check('opening-we-panel-does-not-force-focus',await page.evaluate(()=>window.__programFocusCalls),0);
  check('opens-without-native-modal-api', await page.locator('.hud-console').evaluate(node => !node.hidden));
  check('background-pointer-input-is-blocked', await page.locator('.header').evaluate(node => getComputedStyle(node).pointerEvents === 'none'));
  await page.keyboard.press('Shift+Tab');
  check('tab-stays-inside-dialog', await page.locator('.hud-console').evaluate(node => node.contains(document.activeElement)));
  await page.locator('[data-setting="locale"]').selectOption('zh-CN');
  check('chinese-dashboard', await page.getAttribute('html', 'lang'), 'zh-CN');
  check('we-import-enabled', await page.locator('[data-control="import-files"]').isEnabled());
  await page.evaluate(() => window.wallpaperPropertyListener.applyGeneralProperties({ fps: 60 }));
  check('we-ceiling-visible', (await page.locator('.console__status').textContent()).includes('WE帧率上限60'));
  await page.locator('[data-setting="targetFps"]').selectOption('180');
  await page.locator('[data-setting="quality"]').selectOption('high');
  check('high-refresh-select-operates', await page.locator('[data-setting="targetFps"]').inputValue(), '180');
  await page.locator('[data-setting="autoTravel"]').uncheck();
  await page.waitForTimeout(300);
  const choose = page.waitForEvent('filechooser');
  await page.click('[data-control="import-files"]');
  const picker = await choose;
  check('standard-multiple-file-picker-requested', picker.isMultiple());
  await picker.setFiles({ name: 'WE-local-ATCG.fasta', mimeType: 'text/plain', buffer: Buffer.from('>we-local\n' + 'ACGT'.repeat(450) + '\n') });
  await page.waitForSelector('[data-import-status="success"]');
  check('direct-we-import-shared-worker-result', (await page.locator('[data-import-status="success"]').textContent()).includes('1,800 bp'));
  await page.waitForFunction(() => document.querySelector('[data-region="MAIN_TITLE"]').dataset.recordId === 'we-local');
  check('imported-sequence-differs-from-demo', await page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-record-id'), 'we-local');
  check('no-companion-row', !(await page.locator('.console__status').textContent()).includes('BRIDGE'));
  await page.setViewportSize({ width: 1920, height: 600 });
  await page.locator('.hud-console').evaluate(node => { node.scrollTop = 0; });
  const rect = await page.locator('.hud-console').boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.wheel(0, 350); await page.waitForTimeout(300);
  result.measurements.scroll = await page.locator('.hud-console').evaluate(node => ({ top:node.scrollTop, height:node.clientHeight, content:node.scrollHeight }));
  check('dashboard-wheel-scrolls-after-import', result.measurements.scroll.top > 10);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.locator('[data-motion="pause"]').click();
  await page.waitForTimeout(250);
  const dialogRect = await page.locator('.hud-console').boundingBox();
  const clip = { x: dialogRect.x + dialogRect.width / 3, y: 385, width: 200, height: 60 };
  const withCanvas = await page.screenshot({ clip });
  await page.locator('body > .helix-canvas').evaluateAll(nodes => nodes.forEach(node => { node.style.visibility = 'hidden'; }));
  check('dashboard-fully-covers-webgl-canvas', Buffer.compare(withCanvas, await page.screenshot({ clip })), 0);
  await page.locator('body > .helix-canvas').evaluateAll(nodes => nodes.forEach(node => { node.style.visibility = ''; }));
  await page.screenshot({ path: join(out, 'we-import-zh.png') });
  await page.keyboard.press('Escape');
  check('escape-closes-without-native-api', await page.locator('.hud-console').evaluate(node => node.hidden));
  check('no-native-dialog-elements', await page.evaluate(() => document.querySelectorAll('dialog').length === 0));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-region="MAIN_TITLE"]')?.dataset.recordId === 'we-local');
  check('reload-restores-we-local-data', true);
  await page.click('[data-control="console-open"]');
  check('persistent-store-reported', (await page.locator('.console__status').textContent()).includes('Local cache'));
  const badChoose = page.waitForEvent('filechooser'); await page.click('[data-control="import-files"]');
  await (await badChoose).setFiles({ name: 'invalid.gb', mimeType: 'text/plain', buffer: Buffer.from('This is not a biological sequence file.') });
  await page.waitForSelector('[data-import-status="error"]');
  check('failed-import-retains-previous-view', await page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-record-id'), 'we-local');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-region="MAIN_TITLE"]')?.dataset.recordId === 'we-local');
  check('failed-import-retains-previous-persisted-data', true);
  await page.click('[data-control="console-open"]');
  await page.locator('[data-setting="autoTravel"]').uncheck();
  await page.locator('[data-setting="travelBpPerSecond"]').fill('2');
  await page.locator('[data-setting="travelBpPerSecond"]').dispatchEvent('change');
  await page.locator('[data-setting="autoTravel"]').check();
  const before = Number(await page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-focus-bp'));
  await page.waitForTimeout(2200);
  const after = Number(await page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-focus-bp'));
  result.measurements.travel = { before, after, seconds: 2.2 };
  check('readable-travel-speed-still-matches-real-focus', after - before >= 2 && after - before <= 6);
  await page.locator('[data-setting="autoTravel"]').uncheck(); await page.waitForTimeout(250);
  const paused = await page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-focus-bp');
  await page.waitForTimeout(700);
  check('stopping-travel-stops-coordinate-strip', await page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-focus-bp'), paused);
  await page.click('[data-control="console-close"].hud-console__close');
  await page.click('[data-control="console-open"]');
  await page.click('.hud-console-backdrop', { position: { x: 5, y: 5 } });
  check('backdrop-closes-dashboard', await page.locator('.hud-console').evaluate(node => node.hidden));
  check('no-companion-network-requests', requests.every(url => url.startsWith(origin + '/')));
  await page.screenshot({ path: join(out, 'we-restored.png') });

  const qa = await context.newPage();
  qa.on('pageerror', error => result.errors.push(String(error)));
  await qa.goto(origin + '/__qa/we.html');
  await qa.waitForFunction(() => window.__DNAWALL_TEST__?.helix.capture()?.ready);
  await qa.evaluate(() => window.__DNAWALL_TEST__.awaitReady());
  result.measurements.smoothness=[];
  for(const speed of [1,2]){
    await qa.evaluate(async speed=>{
      const h=window.__DNAWALL_TEST__;await h.dispatch.seek(99);
      h.updateSettings({rotationDegPerSecond:0,travelBpPerSecond:speed,targetFps:60,quality:'medium'});h.helix.run({rotation:false,travel:true});
    },speed);
    const samples=await qa.evaluate(()=>new Promise(resolve=>{
      const rows=[],end=performance.now()+1800;
      function frame(t){
        const tick=document.querySelector('[data-ruler-tick="101"]'),base=document.querySelector('[data-helix-view="main"] .helix-hit[data-bp="100"]');
        rows.push({t,x:tick?.getBoundingClientRect().x,baseX:Number(base?.getAttribute('cx')),focus:Number(document.querySelector('[data-region="MAIN_TITLE"]').dataset.focusBp)});
        if(t<end)requestAnimationFrame(frame);else resolve(rows);
      }requestAnimationFrame(frame);
    }));
    let stillSince=samples[0].t,longestStill=0,backward=0,maxStep=0;
    check(`slow-${speed}-bp-samples-have-real-ruler-and-molecule-coordinates`,samples.length>30&&samples.every(s=>Number.isFinite(s.x)&&Number.isFinite(s.baseX)));
    for(let i=1;i<samples.length;i++){
      if(Math.abs(samples[i].x-samples[i-1].x)>.01){longestStill=Math.max(longestStill,samples[i].t-stillSince);stillSince=samples[i].t;}
      if(samples[i].x>samples[i-1].x+.5)backward++;
      maxStep=Math.max(maxStep,Math.abs(samples[i].x-samples[i-1].x));
    }
    longestStill=Math.max(longestStill,samples.at(-1).t-stillSince);
    result.measurements.smoothness.push({speed,longestStill,backward,maxStep,samples});
    check(`slow-${speed}-bp-ruler-does-not-stop-between-commits`,longestStill<90);
    check(`slow-${speed}-bp-ruler-does-not-jump-backwards`,backward,0);
    check(`slow-${speed}-bp-coordinate-commits-do-not-jump-forward`,maxStep<5);
    check(`slow-${speed}-bp-ruler-actually-moves`,samples.at(-1).x<samples[0].x-8);
    check(`slow-${speed}-bp-molecule-also-moves`,samples.at(-1).baseX<samples[0].baseX-8);
  }
  result.measurements.actualFps={};
  for(const fps of [15,30,60,120,180]){
    await qa.evaluate(fps=>{const h=window.__DNAWALL_TEST__;h.updateSettings({targetFps:fps,quality:'low'});h.we({kind:'general',patch:{fps:180}});h.helix.resetMetrics();},fps);
    await qa.waitForTimeout(1300);
    result.measurements.actualFps[fps]=await qa.evaluate(()=>window.__DNAWALL_TEST__.helix.capture().frames);
  }
  check('changing-target-changes-actual-draw-rate',result.measurements.actualFps[60].averageFps>result.measurements.actualFps[15].averageFps*2.5);
  check('high-target-is-not-fixed-at-thirty',result.measurements.actualFps[180].averageFps>60);
  const quality = {};
  for (const value of ['low', 'medium', 'high']) {
    quality[value] = await qa.evaluate(value => {
      const hook = window.__DNAWALL_TEST__; hook.updateSettings({ quality: value });
      const c = hook.helix.capture(); return { backend: c.backend, target: c.renderTarget, particles: c.allocatedParticles, bases: c.geometry.bases.length };
    }, value);
  }
  result.measurements.quality = quality;
  check('real-webgl-renderer', quality.high.backend, 'webgl2');
  check('quality-changes-render-resolution', quality.low.target.width < quality.medium.target.width && quality.medium.target.width < quality.high.target.width);
  check('quality-changes-particles', quality.low.particles < quality.medium.particles && quality.medium.particles < quality.high.particles);
  check('quality-preserves-all-scientific-bases', quality.low.bases === quality.medium.bases && quality.medium.bases === quality.high.bases);
  await qa.evaluate(() => {
    const h = window.__DNAWALL_TEST__; h.updateSettings({ quality: 'low', targetFps: 180, autoTravel: true });
    h.we({ kind: 'general', patch: { fps: 15 } }); h.helix.resetMetrics(); h.helix.run({ travel: true });
  });
  const start = await qa.evaluate(() => ({ now: performance.now(), count: window.__DNAWALL_TEST__.helix.capture().frames.drawCount }));
  await qa.waitForTimeout(2300);
  const end = await qa.evaluate(() => ({ now: performance.now(), ...window.__DNAWALL_TEST__.helix.capture().frames }));
  const rate = (end.drawCount - start.count) * 1000 / (end.now - start.now);
  result.measurements.fps = { start, end, rate, requested: 180, hostCap: 15 };
  check('host-ceiling-caps-actual-draws-including-scientific-commits', rate > 5 && rate <= 16);
  await qa.evaluate(() => window.__DNAWALL_TEST__.we({ kind: 'pause', paused: true }));
  const stopped = await qa.evaluate(() => window.__DNAWALL_TEST__.helix.capture().frames.drawCount);
  await qa.waitForTimeout(400);
  check('host-pause-stops-actual-draws', await qa.evaluate(() => window.__DNAWALL_TEST__.helix.capture().frames.drawCount), stopped);
  await qa.evaluate(() => window.__DNAWALL_TEST__.we({ kind: 'pause', paused: false }));
  await qa.waitForTimeout(200);
  check('host-resume-renders-again', await qa.evaluate(count => window.__DNAWALL_TEST__.helix.capture().frames.drawCount > count, stopped));
  check('no-page-errors', result.errors, []);
  result.status = 'PASS';
} catch (error) { result.status = 'FAIL'; result.failure = error.stack; throw error; }
finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify(result, null, 2) + '\n');
  await browser.close(); server.close();
}
