import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {repo} from './release-files.mjs';
import {serve,chromium,candidate,bundleSha,qaPage} from './release-browser-lib.mjs';
const mode=process.argv[2]??'frames';
if(!['soak','frames'].includes(mode))throw Error('MODE');
const out=join(repo,'reports/task-09/evidence/performance');mkdirSync(out,{recursive:true});
const save=(name,value)=>writeFileSync(join(out,name+'.json'),JSON.stringify(value,null,2));
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
const errors=[];const proc=await browser.newBrowserCDPSession();
let p;
async function metrics(){
 const state=await p.evaluate(()=>{const a=window.__DNAWALL_TEST__,h=a.helix.capture();return {now:performance.now(),focusBp:a.view().focusBp,resources:h.resources,frames:h.frames,motion:h.motion,renderTarget:h.renderTarget,webgl:h.webgl,quality:h.options.quality};});
 const cdp=await p.context().newCDPSession(p);await cdp.send('Performance.enable');
 const m=await cdp.send('Performance.getMetrics'),dom=await cdp.send('Memory.getDOMCounters');await cdp.detach();
 let cpu;try{cpu=await proc.send('SystemInfo.getProcessInfo');}catch{cpu=null;}
 return {...state,wallUtc:new Date().toISOString(),metrics:Object.fromEntries(m.metrics.map(x=>[x.name,x.value])),dom,processCpu:cpu};
}
try{
 p=await qaPage(browser,origin);p.on('pageerror',e=>errors.push(String(e)));
 await p.evaluate(()=>{const a=window.__DNAWALL_TEST__;a.updateSettings({quality:'medium',targetFps:30,autoTravel:false});a.helix.run({rotation:true,travel:false});});
 if(mode==='soak'){
  console.log('SOAK warmup 30s; then actual 1800s. '+new Date().toISOString());
  await p.waitForTimeout(30000);const samples=[await metrics()],start=performance.now();
  save('soak-progress',{candidate,bundleSha,status:'RUNNING',samples});
  for(let i=1;i<=60;i++){
   await p.waitForTimeout(Math.max(0,start+i*30000-performance.now()));samples.push(await metrics());
   save('soak-progress',{candidate,bundleSha,status:'RUNNING',elapsedSeconds:(performance.now()-start)/1000,samples});
   console.log('SOAK '+i+'/60 '+samples.at(-1).resources.live);
  }
  const elapsed=(performance.now()-start)/1000;
  await p.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('release-soak',true));const paused=await metrics();
  await p.waitForTimeout(10000);const pauseEnd=await metrics();
  assert.equal(paused.frames.drawCount,pauseEnd.frames.drawCount);assert.equal(pauseEnd.motion.rafScheduled,false);
  await p.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('release-soak',false));await p.waitForTimeout(2000);const resumed=await metrics();
  for(let i=0;i<12;i++){await p.evaluate(async i=>{const a=window.__DNAWALL_TEST__;await a.helix.seek(i%2?99:120);await a.awaitReady();},i);}
  const rebuilt=await metrics();await p.evaluate(()=>window.__DNAWALL_TEST__.helix.dispose());const disposed=await metrics();
  const first=samples[0],last=samples.at(-1);
  const stable=first.resources.live===last.resources.live&&first.resources.geometries===last.resources.geometries&&first.resources.textures===last.resources.textures;
  assert.ok(elapsed>=1800);assert.ok(stable);assert.equal(disposed.resources.live,0);assert.equal(errors.length,0);
  save('soak',{candidate,bundleSha,status:'PASS_BROWSER_RESOURCE_CHECK',scope:'Headless Edge browser production bundle QA wrapper; actual WE/native/lock screen and GPU utilization NOT_TESTED',browser:browser.version(),elapsedSeconds:elapsed,samples,paused,pauseEnd,resumed,rebuilt,disposed,errors,stable});
 }else{
  const runs=[];
  for(const viewport of [{width:1920,height:1080},{width:3840,height:2160}]){
   await p.setViewportSize(viewport);await p.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());
   await p.waitForTimeout(30000);await p.evaluate(()=>window.__DNAWALL_TEST__.helix.resetMetrics());
   const start=await metrics();await p.waitForTimeout(60000);const end=await metrics();
   const run={viewport,warmupSeconds:30,seconds:(end.now-start.now)/1000,start,end,meets1080pTarget:end.frames.averageFps>=28.5&&end.frames.p95IntervalMs<=50};runs.push(run);save('frames-progress',{candidate,bundleSha,runs});
   console.log(JSON.stringify({viewport,frames:end.frames,gpu:end.webgl}));
  }
  save('frames',{candidate,bundleSha,browser:browser.version(),scope:'Headless Edge browser only; no WE/native FPS claim',runs,errors});assert.equal(errors.length,0);
 }
}catch(e){save(mode+'-failure',{candidate,bundleSha,error:String(e.stack??e),errors});throw e;}
finally{await browser.close();server.close();}
