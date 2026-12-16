/** Measure real SVG glyph bounds against the unchanged main-helix envelope. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,qaPage,bundleSha} from './release-browser-lib.mjs';
const native=process.env.NATIVE_JANK_PORT,label=process.env.DNAWALL_SPACING_LABEL??'spacing-14';
assert.match(label,/^[a-z0-9-]+$/);
const out='reports/share-first-2026-11-07/evidence/'+label;mkdirSync(out,{recursive:true});
let browser,server,origin;const checks=[];
if(native)browser=await chromium.connectOverCDP('http://127.0.0.1:'+native);
else{({server,origin}=await serve());browser=await chromium.launch({channel:'msedge',headless:true});}
try{
 for(const [width,height]of native?[[0,0]]:[[1034,624],[1920,1080],[2560,1440]])for(const locale of native?['native']:['en','zh-CN']){
  const page=native?browser.contexts()[0].pages()[0]:await qaPage(browser,origin,{width,height});
  if(!native)await page.evaluate(async({width,height,locale})=>{const a=window.__DNAWALL_TEST__;await a.setScenario({...a.scenario(),locale,viewport:{width,height,deviceScaleFactor:1}});await a.awaitReady();a.helix.pause('spacing',true);await a.dispatch.seek(99);a.updateSettings({targetFps:60,travelBpPerSecond:5,rotationDegPerSecond:120});a.helix.run({travel:true,rotation:true});a.helix.pause('spacing',false);},{width,height,locale});
  await page.evaluate(()=>document.fonts.ready);
  const samples=await page.evaluate(()=>new Promise(resolve=>{
   const rows=[],end=performance.now()+3300;
   function frame(){const host=document.querySelector('[data-helix-view="main"]'),r=host.getBoundingClientRect(),tips=[...host.querySelectorAll('.helix-hit')].map(t=>+t.getAttribute('cy'));
    const min=Math.min(...tips),max=Math.max(...tips),halo=(max-min)*.13+2;
    rows.push({min,max,halo,hostWidth:r.width,hostHeight:r.height,explanations:document.querySelectorAll('.helix-caption,.helix-parameters,.helix-pairing-legend,.helix-computed').length,cards:[...host.querySelectorAll('.helix-callout')].filter(c=>c.style.display!=='none').map(c=>({focus:c.classList.contains('helix-callout--focus'),nodeCount:c.querySelectorAll('text').length,lines:[...c.querySelectorAll('text')].filter(t=>t.textContent).map(t=>{const b=t.getBoundingClientRect();return{text:t.textContent,anchor:t.getAttribute('text-anchor'),centreX:+t.getAttribute('x'),x:b.x-r.x,y:b.y-r.y,right:b.right-r.x,bottom:b.bottom-r.y};})}))});
    if(performance.now()<end)requestAnimationFrame(frame);else resolve(rows);
   }requestAnimationFrame(frame);
  }));
  let minGap=Infinity,clipped=0,overlaps=0;
  for(const row of samples){assert.equal(row.explanations,0);assert.equal(row.cards.length,3);for(const card of row.cards){assert.equal(card.nodeCount,2);assert.ok(card.lines.length>=1&&card.lines.length<=2);for(const text of card.lines){assert.equal(text.anchor,'middle');assert.equal(text.centreX,card.lines[0].centreX);assert.doesNotMatch(text.text,/条氢键|H-BONDS|正链|反链|FORWARD|REVERSE/);const gap=card.focus?text.y-(row.max+row.halo):row.min-row.halo-text.bottom;minGap=Math.min(minGap,gap);if(gap<0)overlaps++;if(text.x<-.5||text.right>row.hostWidth+.5||text.y<-.5||text.bottom>row.hostHeight+.5)clipped++;}}}
  const check={size:await page.evaluate(()=>[innerWidth,innerHeight]),locale,frames:samples.length,minGap,clipped,overlaps};checks.push(check);
  writeFileSync(out+`/${width}-${locale}.json`,JSON.stringify(samples));await page.screenshot({path:out+`/${width}-${locale}.png`});if(!native)await page.close();
 }
 const result={status:checks.every(c=>c.frames>=30&&!c.clipped&&!c.overlaps)?'PASS':'FAIL',scope:native?'Actual native production page':'Actual Edge candidate assets',bundleSha,checks};writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));assert.equal(result.status,'PASS');
}finally{await browser.close();if(server)server.close();}
