import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {repo} from './release-files.mjs';
import {serve,chromium,candidate,bundleSha} from './release-browser-lib.mjs';
const out=join(repo,'reports/task-09/evidence/video');mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
const context=await browser.newContext({viewport:{width:1920,height:1080},recordVideo:{dir:out,size:{width:1920,height:1080}}});
try{
 const p=await context.newPage();await p.goto(origin+'/__qa/capture.html');await p.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
 await p.evaluate(async()=>{const a=window.__DNAWALL_TEST__;await a.setScenario({...a.scenario(),focusBp:99,timeMs:0,cameraAngleRad:0,seed:1701});await a.awaitReady();a.helix.run({rotation:true,travel:false});});
 const timeline=[],start=performance.now();
 for(let i=0;i<=31;i++){
  timeline.push(await p.evaluate(()=>{const a=window.__DNAWALL_TEST__,h=a.helix.capture();return {now:performance.now(),view:a.view(),angleRad:h.cameraAngleRad,styleTimeMs:h.styleTimeMs,resources:h.resources,motion:h.motion};}));
  if(i<31)await p.waitForTimeout(Math.max(0,start+(i+1)*1000-performance.now()));
 }
 await p.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('video-complete',true));
 assert.ok(timeline.at(-1).now-timeline[0].now>=30000);assert.ok(timeline.every(t=>t.view.datasetRevision===timeline[0].view.datasetRevision&&t.view.focusBp===99));
 writeFileSync(join(out,'timeline.json'),JSON.stringify({candidate,bundleSha,browser:browser.version(),scope:'Browser QA production-bundle wrapper, not WE/native; rotation-only, fixed pBR322 focus99, seed1701',timeline},null,2));
 const video=p.video();await context.close();await video.saveAs(join(out,'pbr322-rotation-30s.webm'));
}finally{await context.close();await browser.close();server.close();}
