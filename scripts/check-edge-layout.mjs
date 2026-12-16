/** Real candidate browser geometry; native inset transport is explicitly simulated. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,bundleSha} from './release-browser-lib.mjs';
const out='reports/share-first-2026-11-07/evidence/edge-layout-browser';mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
const result={status:'FAIL',bundleSha,scope:'Actual Edge candidate DOM, Worker and renderer; explicitly mocked native hostState work-area inset; no desktop attachment',checks:[],errors:[]};
try{
 for(const [width,height] of [[1034,624],[1920,1080],[2560,1440],[3840,2160],[3440,1440],[1280,1024]])for(const locale of ['en','zh-CN']){
  const page=await browser.newPage({viewport:{width,height}});page.on('pageerror',e=>result.errors.push(e.message));
  await page.addInitScript(()=>{const listeners=new Set();window.__nativeReceive=data=>listeners.forEach(f=>f({data}));window.__regions=[];window.chrome={...window.chrome,webview:{addEventListener:(_,f)=>listeners.add(f),removeEventListener:(_,f)=>listeners.delete(f),postMessage:m=>{if(m.type==='desktopControls')window.__regions.push(m.payload.controls);window.__nativeReceive({schemaVersion:1,id:m.id,ok:true,result:{accepted:true}});}}};});
  await page.goto(origin+'/__qa/capture.html');await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
  await page.evaluate(async({width,height,locale})=>{const a=window.__DNAWALL_TEST__;await a.setScenario({...a.scenario(),locale,viewport:{width,height,deviceScaleFactor:1}});await a.awaitReady();},{width,height,locale});
  for(const reserve of [0,96]){
   await page.evaluate(bottomRatio=>window.__nativeReceive({schemaVersion:1,type:'hostState',payload:{role:'renderer',displayId:'screen-0',nativeAvailable:false,desktopInsets:{bottomRatio}}}),reserve/height);
   await page.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());
   const state=await page.evaluate(()=>{const a=window.__DNAWALL_TEST__,l=a.captureState('edge');const rect=n=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};return{page:rect(document.querySelector('.page')),panels:[...document.querySelectorAll('.hud [data-region]')].map(rect),controls:window.__regions.at(-1),buttons:[...document.querySelectorAll('[data-control="console-open"],[data-control="locale-toggle"]')].map(rect),strandedness:a.model().strandedness,note:document.querySelector('.lower-left').textContent,scale:l.layout?.s??parseFloat(document.querySelector('.hud').style.getPropertyValue('--s')),clipped:l.dom.clippedText};});
   const bottom=Math.max(38*Math.min(width/1920,height/1080),reserve);
   assert.ok(Math.abs(state.page.x)<.05&&Math.abs(state.page.y)<.05);assert.ok(Math.abs(state.page.right-width)<.05);assert.ok(Math.abs(state.page.bottom-(height-bottom))<.05);
   assert.equal(state.panels.length,18);assert.ok(state.panels.every(r=>r.x>=-.1&&r.y>=-.1&&r.right<=width+.1&&r.bottom<=height-bottom+.1));
   assert.equal(state.controls.length,2);state.controls.forEach((r,i)=>{const b=state.buttons[i];assert.ok(Math.abs(r.x*width-b.x)<.1&&Math.abs(r.y*height-b.y)<.1&&Math.abs(r.width*width-b.width)<.1&&Math.abs(r.height*height-b.height)<.1);});
   assert.equal(state.strandedness,'unknown');assert.ok(state.note.includes(locale==='en'?'STRANDEDNESS NOT DECLARED':'文件未标注链型'));
   result.checks.push({width,height,locale,taskbarPx:reserve,page:state.page,bottomReserved:bottom,regions:18,buttonAlignment:'PASS',clippedText:state.clipped});
  }
  if(width===2560||width===1034)await page.screenshot({path:out+'/'+width+'x'+height+'-'+locale+'.png'});
  await page.close();
 }
 assert.equal(result.errors.length,0);result.status='PASS_GEOMETRY_AND_BUTTONS';
}catch(e){result.error=e.message;process.exitCode=1;}finally{writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');await browser.close();server.close();}
console.log(JSON.stringify({status:result.status,checks:result.checks.length,error:result.error,bundleSha}));
