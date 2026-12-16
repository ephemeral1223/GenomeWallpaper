import assert from 'node:assert/strict';
import {serve,chromium,bundleSha} from './release-browser-lib.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const label=process.env.DNAWALL_RESET_LABEL??'baseline-10';assert.ok(/^[a-z0-9-]+$/.test(label));
const speed=Number(process.env.DNAWALL_LABEL_SPEED??5);assert.ok(Number.isFinite(speed)&&speed>=1&&speed<=240);
const out='reports/share-first-2026-11-07/evidence/label-reset/'+label;mkdirSync(out,{recursive:true});
const nativePort=process.env.NATIVE_JANK_PORT;let server=null,origin='',browser;
if(nativePort){
 for(let attempt=0;attempt<60;attempt++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+nativePort);break;}catch{await new Promise(r=>setTimeout(r,250));}}
 assert.ok(browser,'Native inspection page did not become ready');
}else{({server,origin}=await serve());browser=await chromium.launch({channel:'msedge',headless:true});}
try{
 const page=nativePort?browser.contexts()[0].pages()[0]:await browser.newPage({viewport:{width:1920,height:1080}});
 if(!nativePort){
  await page.goto(origin+'/__qa/capture.html');
  await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
  await page.evaluate(async speed=>{const h=window.__DNAWALL_TEST__;h.helix.pause('probe',true);await h.dispatch.seek(99);h.updateSettings({targetFps:60,travelBpPerSecond:speed,rotationDegPerSecond:0});h.helix.run({rotation:false,travel:true});h.helix.pause('probe',false);},speed);
 }else await page.waitForSelector('[data-helix-view="main"] .helix-hit');
 const rows=await page.evaluate(()=>new Promise(resolve=>{
  const rows=[],h=window.__DNAWALL_TEST__,end=performance.now()+5000;
  const sample=kind=>{const root=document.querySelector('[data-helix-view="main"]');rows.push({kind,t:performance.now(),focus:h?.view()?.focusBp??Number(document.querySelector('[data-region="MAIN_TITLE"]')?.dataset.focusBp),offset:Number(document.querySelector('.ruler')?.dataset.visualOffsetBp),cards:[...root.querySelectorAll('.helix-callout')].map((c,slot)=>({slot,bp:Number(c.dataset.bp),focus:c.classList.contains('helix-callout--focus'),visible:c.style.display!=='none',text:c.querySelector('text')?.textContent,x:Number(c.querySelector('text')?.getAttribute('x')),anchorX:Number(c.querySelector('circle')?.getAttribute('cx')),anchorY:Number(c.querySelector('circle')?.getAttribute('cy'))})),directions:[...root.querySelectorAll('.helix-label')].filter(c=>c.textContent==='5′'||c.textContent==='3′').map(c=>({x:Number(c.getAttribute('x')),y:Number(c.getAttribute('y'))})),tips:[...root.querySelectorAll('.helix-hit')].map(c=>({bp:Number(c.dataset.bp),instance:Number(c.dataset.instance),x:Number(c.getAttribute('cx')),y:Number(c.getAttribute('cy'))}))});};
  let revision='';const observer=new MutationObserver(()=>{const next=document.querySelector('[data-helix-view="main"]')?.dataset.viewRevision;if(next!==revision){revision=next;sample('commit');}});
  observer.observe(document.querySelector('.hud'),{subtree:true,childList:true,attributes:true});
  function frame(){sample('raf');if(performance.now()<end)requestAnimationFrame(frame);else{observer.disconnect();resolve(rows);}}requestAnimationFrame(frame);
 }));
 const changes=[];
 for(let i=1;i<rows.length;i++)if(rows[i].focus!==rows[i-1].focus){const a=rows[i-1],b=rows[i];changes.push({from:a.focus,to:b.focus,kind:b.kind,dt:b.t-a.t,cards:b.cards.map(c=>{const p=a.cards.find(p=>p.slot===c.slot);return{slot:c.slot,fromBp:p?.bp,toBp:c.bp,visible:c.visible,dx:p?c.x-p.x:null,anchorDx:p?c.anchorX-p.anchorX:null};}),commonBaseMaxRight:Math.max(...b.tips.map(p=>{const q=a.tips.find(q=>q.bp===p.bp);return q?p.x-q.x:-Infinity;}))});}
 const summary={bundleSha,scope:nativePort?'Actual visible native production DOM at RAF and worker-commit boundaries, including label replacements; no QA hook':'Edge window commit boundary role/identity/position observations, all labels including replacements',commits:changes.length,cardRightResets:changes.flatMap(c=>c.cards).filter(c=>c.visible&&c.dx>.25).length,maxCardRightReset:Math.max(...changes.flatMap(c=>c.cards.map(c=>c.dx??0))),changedRoleBp:changes.flatMap(c=>c.cards).filter(c=>c.fromBp!==c.toBp).length,changes:changes.slice(0,8)};
 let interiorRetiredLabels=0,trackedCardRightResets=0,focusRightResets=0,directionResets=0,maxTrackedCardRightReset=0;const admissions=[];
 for(let i=1;i<rows.length;i++){
  const a=rows[i-1],b=rows[i];
  for(const c of b.cards){
   const previous=c.focus?a.cards.find(p=>p.focus):a.cards.find(p=>!p.focus&&p.bp===c.bp);
   if(previous){const dx=c.x-previous.x;if(c.visible&&previous.visible&&dx>.25){trackedCardRightResets++;if(c.focus)focusRightResets++;maxTrackedCardRightReset=Math.max(maxTrackedCardRightReset,dx);}}
   else if(!c.focus)admissions.push({bp:c.bp,distanceFromEnteringEdge:b.tips.length-1-b.tips.find(p=>p.bp===c.bp)?.instance});
  }
  if(a.focus!==b.focus){
   for(const c of a.cards.filter(c=>!c.focus))if(b.tips.some(p=>p.bp===c.bp)&&!b.cards.some(p=>!p.focus&&p.bp===c.bp))interiorRetiredLabels++;
   for(let j=0;j<b.directions.length;j++)if(Math.abs(b.directions[j].x-a.directions[j].x)>.25)directionResets++;
  }
 }
 const violations=[];
 if(changes.length<20)violations.push('Insufficient scientific window commits');
 if(interiorRetiredLabels)violations.push('Sequence labels were retired inside the displayed window');
 if(trackedCardRightResets)violations.push('Visible tracked labels or focus readout moved right');
 if(directionResets)violations.push('Window direction markers rebased horizontally');
 if(admissions.some(a=>a.distanceFromEnteringEdge>4))violations.push('New sequence label admitted into the interior');
 Object.assign(summary,{travelBpPerSecond:speed,interiorRetiredLabels,trackedCardRightResets,focusRightResets,maxTrackedCardRightReset,directionResets,admissions,violations,status:process.argv.includes('--observe-only')?'OBSERVED':violations.length?'FAIL':'PASS'});
 await page.screenshot({path:out+'/final.png'});
 writeFileSync(out+'/rows.json',JSON.stringify(rows));writeFileSync(out+'/summary.json',JSON.stringify(summary,null,2));console.log(JSON.stringify({label,status:summary.status,commits:changes.length,interiorRetiredLabels,trackedCardRightResets,directionResets,admissions:admissions.length,violations}));
 if(!process.argv.includes('--observe-only'))assert.deepEqual(violations,[]);
}finally{await browser.close();if(server)await new Promise(r=>server.close(r));}
