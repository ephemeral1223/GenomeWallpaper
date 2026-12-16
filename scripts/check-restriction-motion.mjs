/** Continuous local restriction-site motion and ATCG-only molecule labels. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,qaPage,bundleSha} from './release-browser-lib.mjs';
const port=process.env.NATIVE_JANK_PORT,label=process.env.DNAWALL_RESTRICTION_LABEL??'restriction-motion-18';assert.match(label,/^[a-z0-9-]+$/);
const out='reports/share-first-2026-11-07/evidence/'+label;mkdirSync(out,{recursive:true});let browser,server,origin;
if(port)browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);else{({server,origin}=await serve());browser=await chromium.launch({channel:'msedge',headless:true});}
try{
 const page=port?browser.contexts()[0].pages()[0]:await qaPage(browser,origin,{width:1034,height:624});
 if(!port)await page.evaluate(async()=>{const a=window.__DNAWALL_TEST__;a.helix.pause('restriction',true);await a.dispatch.seek(320);a.updateSettings({targetFps:60,travelBpPerSecond:5,rotationDegPerSecond:24});a.helix.run({travel:true,rotation:true});a.helix.pause('restriction',false);});
 const rows=await page.evaluate(()=>new Promise(resolve=>{const rows=[],end=performance.now()+5000;function sample(){const g=document.querySelector('.restriction-graphic'),matrix=g.querySelector('.restriction__viewport')?.getScreenCTM();rows.push({t:performance.now(),revision:document.querySelector('[data-helix-view="main"]').dataset.viewRevision,focus:+g.dataset.focusBp,phase:+g.dataset.visualOffsetBp,span:+g.dataset.windowLength,length:+g.dataset.recordLength,circular:g.dataset.circular==='true',start:+g.dataset.windowStart,width:matrix?Number(g.dataset.trackWidth)*matrix.a:0,clipLeft:matrix?.e??0,nonBases:[...document.querySelectorAll('[data-helix-view="main"] .helix-label')].map(n=>n.textContent).filter(t=>!/^[ATCG]$/.test(t)),hits:[...g.querySelectorAll('.viz-hit')].map(n=>({id:n.dataset.restrictionId,position:+n.dataset.position,x:n.querySelector('.viz__hit').getBoundingClientRect().x})),enzymes:[...g.querySelectorAll('.viz-enzyme')].map(n=>({enzyme:n.dataset.enzyme,position:Number(n.dataset.nearestPosition),distance:Number(n.dataset.nearestDistance)}))});}
  let revision='';const observer=new MutationObserver(()=>{const next=document.querySelector('[data-helix-view="main"]').dataset.viewRevision;if(next!==revision){revision=next;sample();}});observer.observe(document.querySelector('.hud'),{attributes:true,childList:true,subtree:true});function frame(){sample();if(performance.now()<end)requestAnimationFrame(frame);else{observer.disconnect();resolve(rows);}}requestAnimationFrame(frame);
 }));
 const violations=[];let comparisons=0,maxStepErrorPx=0,largestTravelPx=0,wrongDistance=0,midCommitMotion=0,commits=0;
 const first=rows[0],firstPositions=new Map(first.hits.map(h=>[h.id,h.x]));
 for(let i=0;i<rows.length;i++){
  const row=rows[i];if(!Number.isFinite(row.span)||row.span<=0||!row.width){violations.push('Restriction panel lacks a local viewport');break;}
  if(row.nonBases.length){violations.push('Non-ATCG floating molecule text remains');break;}
  for(const enzyme of row.enzymes){if(!Number.isFinite(enzyme.position))continue;const d=enzyme.position-row.focus,expected=row.circular?((d+row.length/2)%row.length+row.length)%row.length-row.length/2:d;if(Math.abs(expected-enzyme.distance)>1e-6)wrongDistance++;}
  for(const hit of row.hits)if(firstPositions.has(hit.id))largestTravelPx=Math.max(largestTravelPx,Math.abs(hit.x-firstPositions.get(hit.id)));
  if(!i)continue;const previous=rows[i-1];if(row.revision!==previous.revision)commits++;
  let delta=row.focus+row.phase-previous.focus-previous.phase;if(row.circular)delta=((delta+row.length/2)%row.length+row.length)%row.length-row.length/2;
  for(const hit of row.hits){const old=previous.hits.find(h=>h.id===hit.id);if(!old||old.x<previous.clipLeft+4||old.x>previous.clipLeft+previous.width-4||hit.x<row.clipLeft+4||hit.x>row.clipLeft+row.width-4)continue;
   const startDelta=row.circular?delta:row.start+row.phase-previous.start-previous.phase;
   maxStepErrorPx=Math.max(maxStepErrorPx,Math.abs(hit.x-old.x+startDelta*row.width/row.span));comparisons++;if(row.revision===previous.revision&&Math.abs(hit.x-old.x)>.001)midCommitMotion++;
  }
 }
 if(!violations.length){if(comparisons<50||commits<20)violations.push('Insufficient actual site/window observations');if(largestTravelPx<2)violations.push('Restriction sites stayed static');if(maxStepErrorPx>.02)violations.push('Restriction site rebased or moved at the wrong rate');if(wrongDistance)violations.push('Nearest-site distance disagrees with actual position');if(midCommitMotion<20)violations.push('Sites only moved at scientific commits');}
 const result={status:violations.length?'FAIL':'PASS',scope:port?'Actual native production page':'Actual Edge candidate page',bundleSha,travelBpPerSecond:5,frames:rows.length,commits,comparisons,maxStepErrorPx,largestTravelPx,wrongDistance,midCommitMotion,violations};writeFileSync(out+'/rows.json',JSON.stringify(rows));writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');await page.screenshot({path:out+'/final.png'});console.log(JSON.stringify(result));if(!process.argv.includes('--observe-only'))assert.deepEqual(violations,[]);
}finally{await browser.close();if(server)server.close();}
