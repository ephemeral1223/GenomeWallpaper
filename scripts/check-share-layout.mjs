/** Scientific identity and layout checks for retained HUD regions. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {repo} from './release-files.mjs';
import {serve,chromium,bundleSha,qaPage} from './release-browser-lib.mjs';
const label=process.env.DNAWALL_LAYOUT_LABEL??'layout-10';assert.ok(/^[a-z0-9-]+$/.test(label));
const out=join(repo,'reports/share-first-2026-11-07/evidence',label);mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
const result={scope:'Actual Edge candidate assets in QA wrapper; layout/identity only, not native frame-pacing acceptance',bundleSha,status:'FAIL',checks:[],errors:[]};
try{
 for(const [width,height]of [[1034,624],[1920,1080],[2560,1440]])for(const locale of ['en','zh-CN']){
  const page=await qaPage(browser,origin,{width,height});page.on('pageerror',e=>result.errors.push(String(e)));
  await page.evaluate(async({width,height,locale})=>{const a=window.__DNAWALL_TEST__;await a.setScenario({...a.scenario(),locale,viewport:{width,height,deviceScaleFactor:1}});await a.awaitReady();},{width,height,locale});
  for(const focus of [100,110,120]){
   await page.evaluate(async bp=>{await window.__DNAWALL_TEST__.dispatch.seek(bp);},focus);
   const state=await page.evaluate(()=>{const a=window.__DNAWALL_TEST__,v=a.view();return{view:v,panels:[...document.querySelectorAll('[data-region]')].map(n=>({focus:Number(n.dataset.focusBp),revision:n.dataset.datasetRevision})),overlays:[...document.querySelectorAll('.helix-hit')].every(n=>n.hasAttribute('cx'))};});
   assert.equal(state.view.focusBp,focus);assert.equal(state.panels.length,18);
   assert.ok(state.panels.every(p=>p.focus===focus&&p.revision===state.view.datasetRevision));assert.ok(state.overlays);
  }
  const stem=`${width}x${height}-${locale}`,state=await page.evaluate(stem=>window.__DNAWALL_TEST__.captureState(stem),stem);
  writeFileSync(join(out,stem+'.json'),JSON.stringify(state,null,2));await page.screenshot({path:join(out,stem+'.png')});
  assert.ok(state.meta.stateReady&&state.meta.fontsReady);assert.ok(!state.dom.document.overflowX&&!state.dom.document.overflowY);
  result.checks.push({width,height,locale,status:state.dom.clippedText.length?'FAIL_CLIPPING':'PASS',clippedText:state.dom.clippedText,snapshotIdentitiesChecked:3});await page.close();
 }
 assert.deepEqual(result.errors,[]);result.status=result.checks.every(c=>c.status==='PASS')?'PASS':'FAIL_CLIPPING';
 if(result.status!=='PASS')process.exitCode=1;
}finally{writeFileSync(join(out,'results.json'),JSON.stringify(result,null,2));await browser.close();await new Promise(r=>server.close(r));}
console.log(JSON.stringify({status:result.status,checks:result.checks.length,errors:result.errors.length,bundleSha}));
