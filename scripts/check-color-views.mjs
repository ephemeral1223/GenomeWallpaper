/** Focused regression on ordinary animated pages: color picker lifetime and auxiliary projections. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { homedir } from 'node:os';
const repo = resolve(import.meta.dirname, '..');
const before = process.argv.includes('--before');
const out = resolve(repo, process.env.DNAWALL_COLOR_VIEWS_OUT ?? join('reports/color-views-fix-2026-11-03/evidence', before ? 'before' : 'after'));
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'))('playwright');
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.woff2':'font/woff2' };
const server = createServer((req,res) => {
  const url = new URL(req.url, 'http://localhost');
  const packaged = url.pathname.startsWith('/packaged/');
  const root = join(repo, packaged ? 'dist/we' : '.tools/web-js');
  const file = resolve(root, '.' + (packaged ? url.pathname.slice(9) : url.pathname));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'cache-control':'no-store' }).end(readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel:'msedge', headless:true });
const observations = [], errors = [];
try {
  for (const [width,height] of [[2560,1440],[1034,624]]) {
    const page = await browser.newPage({ viewport:{width,height} });
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(origin + '/index.html');
    await page.waitForSelector('.base'); await page.waitForTimeout(700);
    const layout = await page.evaluate(() => {
      const rect = n => n.getBoundingClientRect().toJSON();
      return { panel: rect(document.querySelector('.lower-left')), text:document.querySelector('.lower-left').textContent,
        views:[...document.querySelectorAll('[data-helix-view]')].map(n => ({ id:n.dataset.helixView, rect:rect(n), svg:rect(n.querySelector('svg')), labels:[...n.querySelectorAll('text')].map(t => ({ text:t.textContent, rect:rect(t) })) })) };
    });
    await page.screenshot({ path:join(out, `scene-${width}.png`) });
    await page.locator('.lower-left').screenshot({ path:join(out, `lower-left-${width}.png`) });
    await page.click('[data-control="console-open"]', { delay:250 });
    const color = page.locator('[data-setting="primaryColor"]');
    // Model Chromium's input -> ongoing scientific commits -> change sequence.
    // Programmatic event injection is explicit; this does not claim an OS picker UI test.
    await color.evaluate(n => { n.focus(); n.value='#ed769b'; n.dispatchEvent(new Event('input',{bubbles:true})); });
    await page.waitForTimeout(650);
    const draft = await color.inputValue();
    const previewStored = await page.evaluate(() => localStorage.getItem('genome-wallpaper.preview-settings.v1'));
    await color.dispatchEvent('change'); await page.waitForTimeout(300);
    const committed = await color.inputValue();
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('genome-wallpaper.preview-settings.v1')).primaryColor);
    observations.push({ width,height,layout,draft,committed,stored,previewStored });
    if (!before) { assert.equal(draft,'#ed769b'); assert.equal(committed,'#ed769b'); assert.equal(stored,'#ed769b'); assert.equal(previewStored,null); }
    await page.keyboard.press('Escape');
    await page.screenshot({ path:join(out, `color-${width}.png`) });
    if (!before) {
      const focus = () => page.locator('[data-helix-view="front"] .helix-view-focus').getAttribute('data-focus-bp');
      const old = await focus(); await page.waitForFunction(bp => document.querySelector('[data-helix-view="front"] .helix-view-focus')?.dataset.focusBp !== bp, old);
      const identity = await page.evaluate(() => [...document.querySelectorAll('.helix-host--vertical')].map(n => ({ revision:n.dataset.viewRevision, focus:n.querySelector('.helix-view-focus').dataset.focusBp })));
      assert.deepEqual(identity[0],identity[1]);
      await page.click('[data-control="locale-toggle"]');
      assert.match(await page.locator('.lower-left').textContent(),/计算补链 · 链型未知/);
      await page.locator('.lower-left').screenshot({ path:join(out, `lower-left-zh-${width}.png`) });
      await page.reload(); await page.waitForSelector('.base');
      await page.click('[data-control="console-open"]');
      assert.equal(await page.locator('[data-setting="primaryColor"]').inputValue(),'#ed769b');
    }
    await page.close();
  }
  if (!before) {
    // Frozen capture is used only for numeric projection comparisons; ordinary
    // animated-page interaction and rendering are exercised above.
    const page = await browser.newPage({ viewport:{width:2560,height:1440} });
    await page.goto(origin+'/capture.html'); await page.waitForFunction(() => window.__DNAWALL_TEST__?.helix.capture()?.ready);
    const projection = await page.evaluate(async () => {
      const api=window.__DNAWALL_TEST__, scenario=api.scenario();
      const results=[];
      for (const cameraAngleRad of [0,Math.PI/2]) {
        await api.setScenario({...scenario,cameraAngleRad}); await api.awaitReady();
        results.push(api.helix.capture());
      }
      return results;
    });
    const view=(capture,id)=>capture.views.find(v=>v.id===id);
    assert.equal(view(projection[0],'front').angleRad,0);
    assert.equal(view(projection[0],'side').angleRad,Math.PI/2);
    assert.deepEqual(view(projection[0],'front').projected,view(projection[1],'front').projected);
    assert.deepEqual(view(projection[0],'side').projected,view(projection[1],'side').projected);
    assert.notDeepEqual(view(projection[0],'main').projected,view(projection[1],'main').projected);
    assert.ok(view(projection[0],'front').projected.some((p,i) => Math.abs(p.reference.x-view(projection[0],'side').projected[i].reference.x)>1));
    writeFileSync(join(out,'fixed-projections.json'),JSON.stringify(projection,null,2));
    const colors = await page.evaluate(async () => {
      const api=window.__DNAWALL_TEST__;
      api.helix.configure({decorations:false});
      const samples=[];
      for (const primaryColor of ['#f04060','#40e080']) {
        api.updateSettings({primaryColor}); await api.awaitReady();
        const canvas=document.querySelector('canvas.helix-canvas:not(.helix-canvas--fallback)');
        const gl=canvas.getContext('webgl2'), pixels=new Uint8Array(canvas.width*canvas.height*4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        let red=0,green=0;
        for(let i=0;i<pixels.length;i+=4) {
          if(pixels[i+3]<50)continue;
          if(pixels[i]>60&&pixels[i]>pixels[i+1]*1.3&&pixels[i]>pixels[i+2]*1.15)red++;
          if(pixels[i+1]>60&&pixels[i+1]>pixels[i]*1.3&&pixels[i+1]>pixels[i+2]*1.15)green++;
        }
        samples.push({primaryColor,red,green,backend:api.helix.capture().backend,computed:api.helix.capture().geometry.computedComplement});
      }
      return samples;
    });
    assert.ok(colors.every(s=>s.backend==='webgl2'&&s.computed));
    assert.ok(colors[0].red>100&&colors[0].red>colors[0].green*3);
    assert.ok(colors[1].green>100&&colors[1].green>colors[1].red*3);
    writeFileSync(join(out,'reference-color-pixels.json'),JSON.stringify(colors,null,2));
    await page.evaluate(async () => { const api=window.__DNAWALL_TEST__; await api.setUiScale(1.5); const s=api.scenario(); await api.setScenario({...s,locale:'zh-CN'}); await api.awaitReady(); });
    const capacity=await page.locator('.lower-left').evaluate(n=>({height:n.clientHeight,scrollHeight:n.scrollHeight,views:[...n.querySelectorAll('.helix-host--vertical')].map(v=>v.getBoundingClientRect().toJSON())}));
    assert.ok(capacity.scrollHeight<=capacity.height+1); assert.ok(capacity.views.every(v=>v.height>100));
    await page.locator('.lower-left').screenshot({path:join(out,'lower-left-zh-ui150.png')});
    writeFileSync(join(out,'capacity-ui150.json'),JSON.stringify(capacity,null,2));
    await page.close();
  }
  assert.deepEqual(errors,[]);
} finally {
  writeFileSync(join(out,'results.json'), JSON.stringify({ before,observations,errors },null,2));
  await browser.close(); server.close();
}
console.log('Color/views observations saved: '+out);
