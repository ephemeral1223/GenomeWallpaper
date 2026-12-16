import assert from 'node:assert/strict';
import { mkdirSync,writeFileSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './release-files.mjs';
import { serve,chromium,candidate,bundleSha,qaPage } from './release-browser-lib.mjs';
const out=join(repo,process.env.DNAWALL_BROWSER_OUT??'reports/task-09/evidence/browser');mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
const checks=[],errors=[],external=[];
let activePage;
const save=(name,value)=>writeFileSync(join(out,name+'.json'),JSON.stringify(value,null,2));
const check=(name,value)=>{assert.ok(value,name);checks.push({name,status:'PASS'});console.log('PASS '+name);};
async function watch(page){page.on('pageerror',e=>errors.push(String(e)));await page.route('**/*',route=>{if(!route.request().url().startsWith(origin)&&!route.request().url().startsWith('data:')){external.push(route.request().url().split('?')[0]);return route.abort();}return route.continue();});}
async function pick(page,files){const chosen=page.waitForEvent('filechooser');await page.click('[data-control="import-files"]');await (await chosen).setFiles(files);}
try{
 const page=activePage=await browser.newPage({viewport:{width:1920,height:1080}});await watch(page);
 await page.goto(origin+'/preview/index.html');await page.waitForSelector('.base');
 check('production-preview-no-test-hook',await page.evaluate(()=>typeof window.__DNAWALL_TEST__==='undefined'));
 await page.click('[data-control="console-open"]');check('browser-import-enabled',await page.locator('[data-control="import-files"]').isEnabled());
 await pick(page,[{name:'release-demo.fa',mimeType:'text/plain',buffer:Buffer.from('>RELEASE_FILE_API\n'+ 'ACGT'.repeat(200)+'\n')}]);
 await page.waitForFunction(()=>document.querySelector('.record__name')?.textContent==='RELEASE_FILE_API');
 check('file-api-import-real-worker-and-store',true);
 const identity=()=>page.locator('[data-region="MAIN_TITLE"]').getAttribute('data-dataset-revision');
 const imported=await identity();
 await pick(page,[{name:'bad.gb',mimeType:'text/plain',buffer:Buffer.from('LOCUS INVALID\nnot a valid genome\n')}]);
 await page.waitForFunction(()=>document.querySelector('.ctl-row--warn')?.textContent?.includes('IMPORT'));
 check('failed-import-retains-dataset',await identity()===imported);
 // Empty FileList dispatch models a picker cancellation; no native dialog claim.
 const cancelled=page.waitForEvent('filechooser');await page.click('[data-control="import-files"]');await (await cancelled).setFiles([]);
 await page.waitForTimeout(100);check('cancelled-picker-retains-dataset',await identity()===imported);
 await page.reload();await page.waitForFunction(()=>document.querySelector('.record__name')?.textContent==='RELEASE_FILE_API');
 check('preview-restores-file-api-import',await identity()===imported);
 await page.click('[data-control="console-open"]');
 await pick(page,join(repo,'tests/fixtures/demo/pbr322-j01749.1.gb'));
 await page.waitForFunction(()=>document.querySelector('.record__name')?.textContent==='SYNPBR322');
 const stored=await page.evaluate(async()=>{
  const db=await new Promise((r,j)=>{const q=indexedDB.open('genome-wallpaper');q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
  const get=(store,key)=>new Promise((r,j)=>{const q=db.transaction(store).objectStore(store).get(key);q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
  const active=await get('meta','active'),dataset=await get('datasets',active.datasetId);db.close();return dataset.manifest;
 });
 check('saved-public-source-hash',stored.sourceFiles[0].sha256==='7660b0fe95a91d492b102192dc72924508a69fda762988aa0923b3d5cc2073f6');save('preview-imported-manifest',stored);
 await page.keyboard.press('Escape');await page.screenshot({path:join(out,'production-preview.png')});await page.close();
 const we=await browser.newPage();await watch(we);await we.goto(origin+'/we/index.html');await we.waitForSelector('.base');
 await we.click('[data-control="console-open"]');check('we-import-requires-companion',await we.locator('[data-control="import-files"]').isDisabled());
 check('we-production-no-test-hook',await we.evaluate(()=>typeof window.__DNAWALL_TEST__==='undefined'));await we.close();
 const matrix=[];
 for(const [width,height,bp]of [[1920,1080,56],[2560,1440,56],[3840,2160,56],[3440,1440,75],[5120,1440,112]])for(const locale of ['en','zh-CN']){
  const shot=await qaPage(browser,origin,{width,height});await watch(shot);
  await shot.evaluate(async({width,height,bp,locale})=>{const api=window.__DNAWALL_TEST__;await api.setScenario({...api.scenario(),detailWindowBp:bp,locale,viewport:{width,height,deviceScaleFactor:1},focusBp:99,timeMs:0,cameraAngleRad:0});await api.awaitReady();},{width,height,bp,locale});
  const stem=`${width}x${height}-${locale}`,state=await shot.evaluate(stem=>window.__DNAWALL_TEST__.captureState(stem),stem);
  check(stem+'-ready-synchronized',state.meta.stateReady&&state.meta.fontsReady&&state.dom.baseCount===bp&&!state.dom.document.overflowX&&!state.dom.document.overflowY&&state.dom.clippedText.length===0);
  save(stem,{candidate,bundleSha,captureScope:'Browser QA HTML wrapper around candidate production bundle; not an actual WE/native screenshot',state});
  await shot.screenshot({path:join(out,stem+'.png')});matrix.push({width,height,bp,locale});await shot.close();
 }
 const extra=await qaPage(browser,origin,{width:5120,height:1440});await extra.evaluate(async()=>{const a=window.__DNAWALL_TEST__;await a.setScenario({...a.scenario(),detailWindowBp:56});await a.awaitReady();});
 save('ultrawide-fixed-56',await extra.evaluate(()=>window.__DNAWALL_TEST__.captureState()));await extra.screenshot({path:join(out,'ultrawide-fixed-56.png')});await extra.close();
 for(const [name,text]of [['unannotated','>SYNTHETIC_unannotated\n'+'ACGT'.repeat(100)+'\n'],['short-all-N','>SYNTHETIC_short\nNNN\n'],['long-name','>SYNTHETIC_'+ 'long_record_label_'.repeat(20)+'\n'+'ACGT'.repeat(100)+'\n']]){
  const p=await qaPage(browser,origin);await p.evaluate(async text=>{await window.__DNAWALL_TEST__.setSources([{sourceFileId:'release-synthetic',displayName:'SYNTHETIC.fa',bytes:text}]);await window.__DNAWALL_TEST__.awaitReady();},text);
  save(name,await p.evaluate(()=>window.__DNAWALL_TEST__.captureState()));await p.screenshot({path:join(out,name+'.png')});await p.close();
 }
 const low=await qaPage(browser,origin);await low.evaluate(async()=>{window.__DNAWALL_TEST__.updateSettings({quality:'low'});await window.__DNAWALL_TEST__.awaitReady();});save('low-quality',await low.evaluate(()=>window.__DNAWALL_TEST__.captureState()));await low.screenshot({path:join(out,'low-quality.png')});await low.close();
 check('offline-no-external-request',external.length===0);check('no-page-errors',errors.length===0);save('matrix',matrix);
}catch(error){save('failure',{error:String(error.stack??error)});if(activePage&&!activePage.isClosed()){await activePage.screenshot({path:join(out,'failure.png')});save('failure-dom',await activePage.evaluate(()=>({text:document.body.innerText,html:document.documentElement.outerHTML.slice(0,15000)})));}throw error;}finally{save('results',{candidate,bundleSha,browser:browser.version(),checks,errors,external});await browser.close();server.close();}
