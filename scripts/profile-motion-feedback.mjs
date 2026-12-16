import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve, chromium, bundleSha } from './release-browser-lib.mjs';
import { repo } from './release-files.mjs';
const out = join(repo, 'reports/we-motion-2026-11-05/evidence');
mkdirSync(out, {recursive:true});
const tag = process.env.DNAWALL_PROFILE_TAG ?? 'before';
const result = {scope:'Edge production bundle; WE callbacks simulated, not actual WE',bundleSha,measurements:[]};
const {server,origin} = await serve();
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const page = await browser.newPage({viewport:{width:2560,height:1440}});
  await page.goto(origin+'/__qa/we.html');
  await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  for (const speed of [2,12]) {
    await page.evaluate(speed=>{
      const h=window.__DNAWALL_TEST__; h.updateSettings({quality:'medium',targetFps:60,travelBpPerSecond:speed,autoTravel:true}); h.helix.run({travel:true}); h.helix.resetMetrics();
      window.__motionSamples={frames:[],ticks:[],long:[]};
      window.__motionObserver=new PerformanceObserver(l=>window.__motionSamples.long.push(...l.getEntries().map(e=>e.duration)));
      window.__motionObserver.observe({type:'longtask'});
      let end=performance.now()+4500;
      function frame(now){
        const mark=document.querySelector('[data-ruler-tick="101"]');
        window.__motionSamples.frames.push(now);
        if(mark) window.__motionSamples.ticks.push({t:now,x:mark.getBoundingClientRect().x});
        if(now<end)requestAnimationFrame(frame);
      } requestAnimationFrame(frame);
    },speed);
    await cdp.send('Profiler.start');
    await page.waitForTimeout(4700);
    const {profile}=await cdp.send('Profiler.stop');
    const counts=new Map(); for(const id of profile.samples??[])counts.set(id,(counts.get(id)??0)+1);
    const top=profile.nodes.map(n=>({name:n.callFrame.functionName,url:n.callFrame.url.includes('app.js')?'app.js':n.callFrame.url,hits:counts.get(n.id)??0})).sort((a,b)=>b.hits-a.hits).slice(0,20);
    const m=await page.evaluate(()=>{window.__motionObserver.disconnect(); const h=window.__DNAWALL_TEST__;return {...window.__motionSamples,render:h.helix.capture().frames};});
    result.measurements.push({speed,...m,top});
  }
} finally { await browser.close();server.close();writeFileSync(join(out,`motion-${tag}.json`),JSON.stringify(result,null,2)+'\n'); }
console.log(JSON.stringify(result.measurements.map(m=>({speed:m.speed,frames:m.frames.length,long:m.long,render:m.render,top:m.top.slice(0,9)}))));
