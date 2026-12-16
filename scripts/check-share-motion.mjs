/** Sample actual production rendering. Capture wrapper only exposes observations. */
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { serve, chromium, bundleSha } from './release-browser-lib.mjs';
import { repo } from './release-files.mjs';
const label=process.env.DNAWALL_MOTION_LABEL??'baseline';
if(!/^[a-z0-9-]+$/.test(label))throw Error('INVALID_LABEL');
const out=join(repo,'reports/share-first-2026-11-07/evidence/motion',label);
mkdirSync(out,{recursive:true});
const {server,origin}=await serve();
const browser=await chromium.launch({channel:'msedge',headless:true});
const result={scope:'Actual Edge production web rendering; not native or WE acceptance',bundleSha,status:'FAILED_OR_INTERRUPTED',errors:[],runs:[]};
try{
 const page=await browser.newPage({viewport:{width:2560,height:1440}});
 page.on('pageerror',e=>result.errors.push(String(e)));
 await page.goto(origin+'/__qa/capture.html');
 await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
 for(const speed of [1,2,5,12,120]){
  await page.evaluate(async speed=>{
   const h=window.__DNAWALL_TEST__;h.helix.pause('probe',true);await h.dispatch.seek(99);
   h.updateSettings({rotationDegPerSecond:0,travelBpPerSecond:speed,targetFps:60,quality:'medium'});
   h.helix.run({rotation:false,travel:true});h.helix.pause('probe',false);
  },speed);
  const samples=await page.evaluate(()=>new Promise(resolve=>{
   const h=window.__DNAWALL_TEST__,rows=[],end=performance.now()+5000;
   function frame(t){
    const focus=h.view()?.focusBp,live=h.live()?.focusBp,ruler=document.querySelector('.ruler');
    const points=[...document.querySelectorAll('[data-helix-view="main"] .helix-hit')].map(n=>({bp:Number(n.dataset.bp),x:n.hasAttribute('cx')?Number(n.getAttribute('cx')):null,y:n.hasAttribute('cy')?Number(n.getAttribute('cy')):null}));
    rows.push({t,focus,live,offset:Number(ruler?.dataset.visualOffsetBp),points});
    if(t<end)requestAnimationFrame(frame);else resolve(rows);
   }requestAnimationFrame(frame);
  }));
  let backward=0,maxJump=0,maxCommitGap=0,lastCommit=samples[0].t,commits=0;
  for(let i=1;i<samples.length;i++){
   const a=samples[i-1],b=samples[i];
   if(b.focus!==a.focus){commits++;maxCommitGap=Math.max(maxCommitGap,b.t-lastCommit);lastCommit=b.t;}
   for(const p of b.points){const q=a.points.find(q=>q.bp===p.bp);if(!q||p.x===null||q.x===null)continue;const dx=p.x-q.x;
    if(dx>.25)backward++;maxJump=Math.max(maxJump,Math.abs(dx));
   }
  }
  const gaps=samples.slice(1).map((r,i)=>r.t-samples[i].t).sort((a,b)=>a-b);
  const summary={speed,frames:samples.length,unpositionedFrames:samples.filter(r=>r.points.some(p=>p.x===null)).length,commits,from:samples[0].focus,to:samples.at(-1).focus,backward,maxJump,maxCommitGap,p95FrameMs:gaps[Math.floor(gaps.length*.95)],maxFrameMs:gaps.at(-1)};
  result.runs.push(summary);writeFileSync(join(out,`speed-${speed}.json`),JSON.stringify(samples));
  console.log(JSON.stringify(summary));
  assert.ok(samples.length>100,`speed ${speed}: insufficient observations`);
  assert.ok(samples.at(-1).t-samples[0].t>=4000,`speed ${speed}: insufficient duration`);
  assert.equal(summary.unpositionedFrames,0,`speed ${speed}: newly unpositioned overlays`);
  assert.equal(summary.backward,0,`speed ${speed}: reference base moved backwards`);
  assert.ok(summary.to>=summary.from+speed*3,`speed ${speed}: scientific window stalled`);
  // At 1bp/s an integer window naturally commits only once per second.
  assert.ok(summary.maxCommitGap<Math.max(1500/speed,500),`speed ${speed}: scientific commits starved`);
  assert.ok(samples.every((r,i)=>i===0||r.focus>=samples[i-1].focus),`speed ${speed}: committed focus rewound`);
 }
 assert.deepEqual(result.errors,[],'production page errors');
 await page.screenshot({path:join(out,'final.png')});
 result.status='PASS';
}finally{
 writeFileSync(join(out,'results.json'),JSON.stringify(result,null,2));
 await browser.close();await new Promise(r=>server.close(r));
}
