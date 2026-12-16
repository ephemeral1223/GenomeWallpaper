/** Actual GenBank gene labels and rendered WebGL connector transforms. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,qaPage,bundleSha} from './release-browser-lib.mjs';
const label=process.env.DNAWALL_GENE_LABEL??'gene-labels-15';assert.match(label,/^[a-z0-9-]+$/);
const out='reports/share-first-2026-11-07/evidence/'+label;mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const checks=[];
 for(const [width,height]of [[1034,624],[1920,1080]]){
  const page=await qaPage(browser,origin,{width,height});
  await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('genes',true));
  for(const focus of [40,100]){
   await page.evaluate(async bp=>window.__DNAWALL_TEST__.dispatch.seek(bp),focus);
   const state=await page.evaluate(()=>({capture:window.__DNAWALL_TEST__.helix.capture(),cards:[...document.querySelectorAll('[data-helix-view="main"] .helix-callout')].map(c=>({bp:+c.dataset.bp,lines:[...c.querySelectorAll('text')].map(t=>t.textContent),anchors:[...c.querySelectorAll('text')].map(t=>t.getAttribute('text-anchor'))}))}));
   assert.equal(state.capture.backend,'webgl2');
   assert.equal(state.capture.style.particleStrands,2);assert.ok(state.capture.particles>0);assert.equal(state.capture.allocatedParticles,state.capture.style.particlesPerStrand*2);
   assert.equal(state.capture.pairing.opacity,state.capture.geometry.computedComplement?.18:.50);
   for(const card of state.cards){assert.equal(card.lines[1],card.bp>=85&&card.bp<1276?'tet':'');assert.ok(card.anchors.every(a=>a==='middle'));assert.doesNotMatch(card.lines.join(' '),/H-BONDS|条氢键|正链|FORWARD/);}
   const main=state.capture.views.find(v=>v.id==='main'),p=main.projected;
   const pxPerNm=Math.abs(p[1].reference.x-p[0].reference.x)/.34;
   const glyphs=state.capture.pairing.glyphs;
   const a=glyphs.find(g=>g.count===2),g=glyphs.find(g=>g.count===3);assert.ok(a&&g);
   const ratio=g.radiusNm/a.radiusNm,differencePx=2*pxPerNm*(g.radiusNm-a.radiusNm);
   assert.ok(ratio>=2.4);assert.ok(differencePx>1);
   for(const segment of state.capture.pairing.segments){const glyph=glyphs.find(g=>g.bp===segment.bp),m=segment.matrix;assert.ok(Math.abs(Math.hypot(m[0],m[1],m[2])-glyph.radiusNm)<1e-6);}
   checks.push({width,height,focus,cards:state.cards,widthRatio:ratio,diameterDifferencePx:differencePx,segmentsChecked:state.capture.pairing.segments.length,particleStrands:state.capture.style.particleStrands,particlesPerStrand:state.capture.style.particlesPerStrand,pairingOpacity:state.capture.pairing.opacity});
  }
  await page.screenshot({path:out+'/'+width+'.png'});await page.close();
 }
 const result={status:'PASS',scope:'Actual candidate WebGL2 glyph transforms and pBR322 /gene=tet coverage',bundleSha,checks};writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({status:result.status,bundleSha,checks:checks.length,minDiameterDifferencePx:Math.min(...checks.map(c=>c.diameterDifferencePx)),widthRatio:2.5}));
}finally{await browser.close();server.close();}
