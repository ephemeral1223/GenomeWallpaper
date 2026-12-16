/** Ordinary-page Chinese typography and complete theme regression. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync,existsSync,statSync,mkdirSync,writeFileSync } from 'node:fs';
import { resolve,join,extname,sep } from 'node:path';
import { homedir } from 'node:os';
const repo=resolve(import.meta.dirname,'..'),before=process.argv.includes('--before');
const out=join(repo,'reports/chinese-theme-fix-2026-11-04/evidence',before?'before':'after');mkdirSync(out,{recursive:true});
const {chromium}=createRequire(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'))('playwright');
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.json':'application/json'};
const server=createServer((req,res)=>{const root=join(repo,'.tools/web-js'),file=resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!file.startsWith(root+sep)||!existsSync(file)||!statSync(file).isFile())return res.writeHead(404).end();res.writeHead(200,{'content-type':mime[extname(file)]??'application/octet-stream','cache-control':'no-store'}).end(readFileSync(file));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true}),results=[],errors=[];
const origin=`http://127.0.0.1:${server.address().port}`;
async function boundaries(page){
 return page.evaluate(()=>{
  const visible=n=>{const s=getComputedStyle(n),r=n.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
  const outside=(a,b)=>a.left<b.left-1||a.right>b.right+1||a.top<b.top-1||a.bottom>b.bottom+1;
  const heads=[...document.querySelectorAll('.hud-region .panel__head')].flatMap(head=>{
   const children=[...head.children].filter(visible),frame=head.getBoundingClientRect(),issues=[];
   for(const child of children)if(outside(child.getBoundingClientRect(),frame))issues.push('outside: '+child.textContent);
   for(let i=1;i<children.length;i++)if(children[i].getBoundingClientRect().left<children[i-1].getBoundingClientRect().right-1)issues.push('overlap: '+head.textContent);
   return issues;
  });
  const svg=[...document.querySelectorAll('.detail-visuals svg text, .paired-ladder text')].filter(visible).filter(n=>outside(n.getBoundingClientRect(),n.closest('svg').getBoundingClientRect())).map(n=>n.textContent);
  const cards=[...document.querySelectorAll('.viz-card .panel__head,.viz-card .viz__metadata,.viz-card .viz__footer')].filter(visible).filter(n=>outside(n.getBoundingClientRect(),n.closest('.viz-card').getBoundingClientRect())).map(n=>n.textContent);
  const panels=[...document.querySelectorAll('.hud-region')].filter(n=>n.scrollHeight>n.clientHeight+1).map(n=>n.dataset.region);
  return {heads,svg,cards,panels};
 });
}
try{
 for(const [width,height] of [[2560,1440],[1920,1080],[1220,630],[1034,624]]){
  const page=await browser.newPage({viewport:{width,height}});page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(origin+'/index.html');await page.waitForSelector('.base');await page.evaluate(()=>document.fonts.ready);
  await page.click('[data-control="locale-toggle"]');await page.waitForTimeout(350);
  const audit=await page.evaluate(()=>{
   const rect=n=>n.getBoundingClientRect().toJSON();
   const heads=[...document.querySelectorAll('.hud-region .panel__head')].map(n=>({region:n.closest('[data-region]').dataset.region,text:n.textContent,rect:rect(n),children:[...n.children].map(c=>({text:c.textContent,rect:rect(c),scroll:c.scrollWidth,width:c.clientWidth}))}));
   const panels=[...document.querySelectorAll('.hud-region')].map(n=>({id:n.dataset.region,rect:rect(n),scrollHeight:n.scrollHeight,height:n.clientHeight}));
   return {heads,panels};
  });
  await page.screenshot({path:join(out,`zh-${width}.png`)});
  await page.locator('.top-metrics').screenshot({path:join(out,`metrics-${width}.png`)});
  await page.locator('.lower-detail').screenshot({path:join(out,`detail-${width}.png`)});
  let theme=null;
  if(!before){
   const colors=()=>page.evaluate(()=>{
    const properties=[['background','body','backgroundColor'],['border','.page','borderTopColor'],['text','.record__ids','color'],['spark','.spark__line','stroke'],['series','.series__line','stroke'],['ring','.ring__track','stroke'],['bars','.viz__bar','fill'],['composition','.viz-composition','fill'],['protein','.viz-residue rect','fill'],['sequence','.paired-ladder rect','fill'],['callouts','.helix-callout__text--0','fill'],['grid','.viz__grid','stroke'],['base','.base--a','color']];
    return Object.fromEntries(properties.map(([name,selector,property])=>{const node=document.querySelector(selector);if(!node)throw Error('Missing theme sample: '+selector);return [name,getComputedStyle(node)[property]];}));
   });
   const original=await colors(),gray=await page.locator('.paired-ladder__complement').first().evaluate(n=>getComputedStyle(n).fill);
   await page.click('[data-control="console-open"]');
   const field=page.locator('[data-setting="primaryColor"]');
   await field.evaluate(n=>{n.value='#ed769b';n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));});
   await page.keyboard.press('Escape');await page.waitForTimeout(300);
   const pink=await colors();
   for(const key of Object.keys(original))assert.notEqual(pink[key],original[key],`theme covers ${key} at ${width}`);
   assert.equal(await page.locator('.paired-ladder__complement').first().evaluate(n=>getComputedStyle(n).fill),gray);
   await page.screenshot({path:join(out,`theme-pink-${width}.png`)});
   await page.click('[data-control="console-open"]');
   await field.evaluate(n=>{n.value='#40e080';n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));});
   await page.keyboard.press('Escape');await page.waitForTimeout(300);
   const green=await colors();for(const key of Object.keys(pink))assert.notEqual(green[key],pink[key],`green covers ${key}`);
   await page.screenshot({path:join(out,`theme-green-${width}.png`)});
   const explanation=await page.locator('.main-ruler .panel__head').getAttribute('title');
   assert.match(explanation,/个碱基位置/);
   if(width===1220)assert.match(await page.locator('.main-ruler .panel__head').textContent(),/61 bp/);
   theme={original,pink,green,gray,explanation};
  }
  const bounds=await boundaries(page);
  if(!before)assert.deepEqual(bounds,{heads:[],svg:[],cards:[],panels:[]},`Chinese boundaries ${width}`);
  results.push({width,height,audit,theme,bounds});
  await page.close();
 }
 if(!before)for(const width of [1920,2560]){
  const page=await browser.newPage({viewport:{width,height:width*9/16}});page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(origin+'/index.html');await page.waitForSelector('.base');await page.evaluate(()=>document.fonts.ready);
  await page.click('[data-control="locale-toggle"]');await page.click('[data-control="console-open"]');
  await page.locator('[data-setting="uiScale"]').fill('1.5');await page.locator('[data-setting="uiScale"]').dispatchEvent('change');
  await page.keyboard.press('Escape');await page.waitForTimeout(350);
  const bounds=await boundaries(page);
  await page.screenshot({path:join(out,`zh-ui150-${width}.png`)});
  assert.deepEqual(bounds,{heads:[],svg:[],cards:[],panels:[]},`Chinese large text boundaries ${width}`);
  await page.click('[data-control="console-open"]');
  await page.locator('dialog').screenshot({path:join(out,`dashboard-zh-ui150-${width}.png`)});
  const fields=await page.locator('dialog').evaluate(dialog=>[...dialog.querySelectorAll('.ctl-field')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.textContent));
  assert.deepEqual(fields,[],'dashboard field widths');
  assert.equal(await page.locator('[data-setting="uiScale"]').inputValue(),'1.5');
  assert.equal(await page.locator('[data-setting="locale"]').inputValue(),'zh-CN');
  results.push({width,uiScale:1.5,bounds,fields});await page.close();
 }
 assert.deepEqual(errors,[]);
}finally{writeFileSync(join(out,'results.json'),JSON.stringify({before,results,errors},null,2));await browser.close();server.close();}
console.log('Theme/layout evidence: '+out);
