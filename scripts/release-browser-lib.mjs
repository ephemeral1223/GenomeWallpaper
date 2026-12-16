import { createServer } from 'node:http';
import { readFileSync,existsSync,lstatSync } from 'node:fs';
import { resolve,join,sep,extname } from 'node:path';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { repo,sha,inside } from './release-files.mjs';
export const candidate=process.env.DNAWALL_RELEASE_ID??'rc-20261104-04';
if(!/^[a-z0-9-]{1,64}$/.test(candidate))throw Error('INVALID_CANDIDATE');
export const releaseRoot=join(repo,'dist/release',candidate);
export const previewRoot=inside(resolve(repo,process.env.DNAWALL_PREVIEW_ROOT??'dist/preview'),join(repo,'dist'));
export const weRoot=inside(resolve(repo,process.env.DNAWALL_WE_ROOT??join(releaseRoot,'we')),join(repo,'dist'));
export const bundleSha=sha(join(previewRoot,'assets/app.js'));
process.env.PLAYWRIGHT_BROWSERS_PATH??=join(repo,'.tools/playwright-browsers');
export const {chromium}=createRequire(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'))('playwright');
export async function serve(){
  const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.png':'image/png'};
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/__qa/capture.html'||path==='/__qa/we.html'){
      // Test-only HTML wrapper; scripts, CSS, fonts and Worker are candidate bytes.
      const we=path==='/__qa/we.html';
      const html=readFileSync(join(we?weRoot:previewRoot,'index.html'),'utf8').replace('<html','<html data-capture="true"').replace('<head>',`<head><base href="/${we?'we':'preview'}/">`);
      return res.writeHead(200,{'content-type':'text/html'}).end(html);
    }
    const root=path.startsWith('/we/')?weRoot:previewRoot;
    const rel=path.startsWith('/we/')?path.slice(3):path.startsWith('/preview/')?path.slice(8):'';
    const file=resolve(root,'.'+rel);
    if(!file.startsWith(root+sep)||!existsSync(file)||!lstatSync(file).isFile())return res.writeHead(404).end();
    res.writeHead(200,{'content-type':mime[extname(file)]??'application/octet-stream','cache-control':'no-store'}).end(readFileSync(file));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  return {server,origin:`http://127.0.0.1:${server.address().port}`};
}
export async function qaPage(browser,origin,viewport={width:1920,height:1080}){
  const page=await browser.newPage({viewport});await page.goto(origin+'/__qa/capture.html');
  await page.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
  await page.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());return page;
}
