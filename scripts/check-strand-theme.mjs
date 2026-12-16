/** Same theme on both actual strand materials and pixels, across color changes. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,qaPage,bundleSha} from './release-browser-lib.mjs';
const out='reports/share-first-2026-11-07/evidence/strand-theme-17';mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await qaPage(browser,origin,{width:1034,height:624});await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('theme',true));
 const checks=[];
 for(const primaryColor of ['#70d0f0','#f04060','#40e080']){
  await page.evaluate(async color=>{const a=window.__DNAWALL_TEST__;a.updateSettings({primaryColor:color});await a.awaitReady();await a.dispatch.seek(100);},primaryColor);
  const sample=await page.evaluate(()=>{
   const a=window.__DNAWALL_TEST__,c=a.helix.capture(),main=c.views.find(v=>v.id==='main');
   const canvas=document.querySelector('canvas.helix-canvas:not(.helix-canvas--fallback)'),gl=canvas.getContext('webgl2'),pixels=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
   const ratio=c.renderTarget.pixelRatio,counts=[{red:0,green:0,blue:0},{red:0,green:0,blue:0}];
   for(const p of main.projected){if(Math.abs(p.reference.y-p.complement.y)<15)continue;for(const [strand,key]of ['reference','complement'].entries()){
    const x=Math.round((main.rect.x+p[key].x)*ratio),y=Math.round(canvas.height-(main.rect.y+p[key].y)*ratio);
    for(let dx=-3;dx<=3;dx++)for(let dy=-3;dy<=3;dy++){const i=((y+dy)*canvas.width+x+dx)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2];if(pixels[i+3]<40)continue;if(r>60&&r>g*1.3&&r>b*1.1)counts[strand].red++;if(g>60&&g>r*1.3&&g>b*1.1)counts[strand].green++;if(b>60&&b>r*1.3)counts[strand].blue++;}
   }}return{style:c.style,backend:c.backend,counts,pairingOpacity:c.pairing.opacity,computed:c.geometry.computedComplement};
  });
  assert.equal(sample.backend,'webgl2');assert.ok(sample.computed);assert.equal(sample.style.strandColors.length,2);assert.equal(sample.style.strandColors[0].color,sample.style.strandColors[1].color);assert.equal(sample.style.strandColors[0].highlight,sample.style.strandColors[1].highlight);assert.equal(sample.style.particleColor,sample.style.strandColors[0].color);assert.equal(sample.style.strandColors[1].dashed,1);assert.equal(sample.pairingOpacity,.18);
  const hue=primaryColor==='#f04060'?'red':primaryColor==='#40e080'?'green':'blue';for(const strand of sample.counts)assert.ok(strand[hue]>20,'Both strands need actual pixels in the selected theme');
  checks.push({primaryColor,...sample});await page.screenshot({path:out+'/'+primaryColor.slice(1)+'.png'});
 }
 const result={status:'PASS',bundleSha,checks};writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({status:'PASS',bundleSha,themes:checks.length,pixelsByStrand:checks.map(c=>({theme:c.primaryColor,counts:c.counts}))}));
}finally{await browser.close();server.close();}
