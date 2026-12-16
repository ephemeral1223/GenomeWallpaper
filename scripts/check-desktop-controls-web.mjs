/** The renderer reports two measured regions; dashboard activation is a host message. */
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {serve,chromium,bundleSha} from './release-browser-lib.mjs';
const out='reports/share-first-2026-11-07/evidence/desktop-controls-web';mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const checks=[];
 for(const role of ['renderer','controller']){
  const page=await browser.newPage({viewport:{width:1034,height:624}});
  await page.addInitScript(role=>{const listeners=new Set(),roots=new WeakMap();let rootId=0;window.__nativeSent=[];window.__nativeReceive=data=>listeners.forEach(f=>f({data}));window.chrome={...window.chrome,webview:{addEventListener:(type,fn)=>listeners.add(fn),removeEventListener:(type,fn)=>listeners.delete(fn),postMessage:message=>{const hud=document.querySelector('.hud');if(hud&&!roots.has(hud))roots.set(hud,++rootId);window.__nativeSent.push({...message,observation:{rootId:hud?roots.get(hud):null,font:document.fonts.status,style:hud?.style.cssText,locale:document.documentElement.lang,viewport:window.__DNAWALL_TEST__?.scenario().viewport}});window.__nativeReceive({schemaVersion:1,id:message.id,ok:true,result:{accepted:true}});}}};window.__testRole=role;},role);
  await page.goto(origin+'/__qa/capture.html');await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
  await page.evaluate(role=>window.__nativeReceive({schemaVersion:1,type:'hostState',payload:{role,displayId:'screen-0',nativeAvailable:role==='controller'}}),role);
  await page.waitForFunction(()=>window.__DNAWALL_TEST__.native().role===window.__testRole);
  if(role==='renderer')await page.waitForFunction(()=>window.__nativeSent.some(m=>m.type==='desktopControls'));
  await page.evaluate(async()=>{await document.fonts.ready;await window.__DNAWALL_TEST__.dispatch.seek(98);await window.__DNAWALL_TEST__.dispatch.seek(99);});
  const layout=await page.evaluate(()=>({regions:window.__nativeSent.filter(m=>m.type==='desktopControls').at(-1)?.payload.controls??[],buttons:[...document.querySelectorAll('[data-control="console-open"],[data-control="locale-toggle"]')].map(b=>{const r=b.getBoundingClientRect();return{x:r.x/innerWidth,y:r.y/innerHeight,width:r.width/innerWidth,height:r.height/innerHeight};})}));
  if(role==='renderer'){assert.equal(layout.regions.length,2);layout.regions.forEach((r,i)=>{for(const k of ['x','y','width','height'])assert.ok(Math.abs(r[k]-layout.buttons[i][k])<1e-6);});}
  else{assert.equal(layout.regions.length,0);await page.evaluate(()=>window.__nativeReceive({schemaVersion:1,type:'openDashboard',payload:{}}));await page.locator('.hud-console').waitFor({state:'visible'});}
  const before=await page.evaluate(()=>window.__nativeSent.filter(m=>m.type==='desktopControls').length);
  await page.evaluate(async()=>{for(const bp of [100,101,102,103])await window.__DNAWALL_TEST__.dispatch.seek(bp);});
  const after=await page.evaluate(()=>window.__nativeSent.filter(m=>m.type==='desktopControls').length);
  writeFileSync(out+'/'+role+'-reports.json',JSON.stringify(await page.evaluate(()=>window.__nativeSent.filter(m=>m.type==='desktopControls').map(m=>({payload:m.payload,observation:m.observation}))),null,2));
  assert.equal(after,before,'Scientific paints must not remeasure/post desktop button regions');checks.push({role,reportedRegions:layout.regions,geometryReportsBefore:before,geometryReportsAfter:after,dashboardMessage:role==='controller'?'PASS':'N/A'});await page.screenshot({path:out+'/'+role+'.png'});await page.close();
 }
 const result={status:'PASS',bundleSha,scope:'Actual Edge candidate with explicitly mocked native transport; no desktop attachment',checks};writeFileSync(out+'/results.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({status:result.status,bundleSha,roles:checks.length}));
}finally{await browser.close();server.close();}
