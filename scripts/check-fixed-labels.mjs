/** Fixed readout positions and real bp content at RAF/worker boundaries. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,bundleSha} from './release-browser-lib.mjs';
const label=process.env.DNAWALL_FIXED_LABEL??'fixed-stations';assert.match(label,/^[a-z0-9-]+$/);
const port=process.env.NATIVE_JANK_PORT,out='reports/share-first-2026-11-07/evidence/fixed-stations/'+label;
mkdirSync(out,{recursive:true});let browser,server,origin;
if(port){for(let i=0;i<60;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);break;}catch{await new Promise(r=>setTimeout(r,250));}}assert.ok(browser,'Native page not ready');}
else{({server,origin}=await serve());browser=await chromium.launch({channel:'msedge',headless:true});}
try{
 const page=port?browser.contexts()[0].pages()[0]:await browser.newPage({viewport:{width:1920,height:1080}});
 if(!port){await page.goto(origin+'/__qa/capture.html');await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);await page.evaluate(async()=>{const h=window.__DNAWALL_TEST__;h.helix.pause('probe',true);await h.dispatch.seek(99);h.updateSettings({targetFps:60,travelBpPerSecond:5,rotationDegPerSecond:24});h.helix.run({travel:true,rotation:true});h.helix.pause('probe',false);});}
 await page.waitForSelector('[data-helix-view="main"] .helix-callout');await page.evaluate(()=>document.fonts.ready);
 const rows=await page.evaluate(()=>new Promise(resolve=>{
  const rows=[],end=performance.now()+5000;
  const sample=kind=>{const root=document.querySelector('[data-helix-view="main"]');rows.push({kind,t:performance.now(),revision:root.dataset.viewRevision,cards:[...root.querySelectorAll('.helix-callout')].map(c=>({slot:c.dataset.anchorSlot,focus:c.classList.contains('helix-callout--focus'),bp:Number(c.dataset.bp),stationX:c.hasAttribute('data-station-x')?Number(c.dataset.stationX):null,visible:c.style.display!=='none',pair:c.dataset.pair,bonds:c.dataset.hydrogenBonds,lines:[...c.querySelectorAll('text')].map(t=>({text:t.textContent,x:Number(t.getAttribute('x')),y:Number(t.getAttribute('y'))}))})),tips:[...root.querySelectorAll('.helix-hit')].map(t=>({bp:Number(t.dataset.bp),x:Number(t.getAttribute('cx')),title:t.querySelector('title').textContent}))});};
  let revision='';const observer=new MutationObserver(()=>{const next=document.querySelector('[data-helix-view="main"]').dataset.viewRevision;if(next!==revision){revision=next;sample('commit');}});observer.observe(document.querySelector('.hud'),{subtree:true,childList:true,attributes:true});
  function frame(){sample('raf');if(performance.now()<end)requestAnimationFrame(frame);else{observer.disconnect();resolve(rows);}}requestAnimationFrame(frame);
 }));
 const initial=new Map(rows[0].cards.map(c=>[c.slot,c]));let maxTextDisplacement=0,wrongSample=0,wrongContent=0,midWindowUpdates=0,commits=0;const distinct=new Map();
 for(let i=0;i<rows.length;i++){
  const row=rows[i];if(i&&row.revision!==rows[i-1].revision)commits++;
  for(const c of row.cards){
   const first=initial.get(c.slot);if(!first||!c.visible)continue;
   c.lines.forEach((line,k)=>{const p=first.lines[k];if(p)maxTextDisplacement=Math.max(maxTextDisplacement,Math.hypot(line.x-p.x,line.y-p.y));});
   if(!distinct.has(c.slot))distinct.set(c.slot,new Set());distinct.get(c.slot).add(c.bp);
   const previous=i?rows[i-1].cards.find(p=>p.slot===c.slot):null;
   if(previous&&previous.bp!==c.bp&&row.revision===rows[i-1].revision&&!c.focus)midWindowUpdates++;
   const actual=row.tips.find(t=>t.bp===c.bp),pair=actual?.title.match(/REF 5′→3′ (.) \/ COMP 3′→5′ (.)/),bonds=actual?.title.match(/(\d+) H-BONDS/);
   if(!actual||!c.lines[0].text.includes(String(c.bp+1))||c.pair!==(pair?pair[1]+'–'+pair[2]:null)||c.bonds!==(bonds?bonds[1]:'unresolved'))wrongContent++;
   if(!c.focus){const nearest=Math.min(...row.tips.map(t=>Math.abs(t.x-c.stationX)));if(c.stationX===null||!actual||Math.abs(actual.x-c.stationX)>nearest+1e-6)wrongSample++;}
  }
 }
 const violations=[];if(rows.length<100||commits<20)violations.push('Insufficient frame/commit observations');if(initial.size!==3)violations.push('Expected three fixed readouts');if(maxTextDisplacement>.05)violations.push('Readout text moved');if(wrongSample)violations.push('Station did not report nearest actual displayed bp');if(wrongContent)violations.push('BP/pair/bond content disagrees with actual geometry');if(midWindowUpdates<10)violations.push('Contents did not advance between worker commits');if([...distinct.values()].some(set=>set.size<10))violations.push('Readout content did not refresh');
 const result={status:violations.length?'FAIL':'PASS',scope:port?'Actual native production page':'Actual Edge candidate page',bundleSha,travelBpPerSecond:5,frames:rows.length,commits,maxTextDisplacement,wrongSample,wrongContent,midWindowUpdates,distinctBpBySlot:Object.fromEntries([...distinct].map(([slot,set])=>[slot,set.size])),violations};
 await page.screenshot({path:out+'/final.png'});writeFileSync(out+'/rows.json',JSON.stringify(rows));writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
 if(!process.argv.includes('--observe-only'))assert.deepEqual(violations,[]);
}finally{await browser.close();if(server)await new Promise(r=>server.close(r));}
