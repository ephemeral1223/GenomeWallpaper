import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {repo} from './release-files.mjs';
import {serve,chromium,candidate,bundleSha} from './release-browser-lib.mjs';
const out=resolve(repo,process.env.DNAWALL_STRESS_OUT??'reports/task-09/evidence/stress');mkdirSync(out,{recursive:true});
const save=(name,value)=>writeFileSync(join(out,name+'.json'),JSON.stringify(value,null,2));
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
const results=[],errors=[];
let active;
const cases=[
 ['20Mb','>SYNTHETIC_20Mb\n'+'ACGT'.repeat(5_000_000)+'\n',20_000_000,1,0],
 ['64records',Array.from({length:64},(_,i)=>'>SYNTHETIC_record_'+i+'\n'+'ACGT'.repeat(250)+'\n').join(''),64_000,64,0],
 ['200kfeatures','LOCUS       SYNTHETIC_200k 1000 bp DNA linear\nFEATURES             Location/Qualifiers\n'+Array.from({length:200_000},(_,i)=>'     misc_feature    '+(i%990+1)+'..'+(i%990+10)+'\n                     /label="SYNTHETIC_'+i+'"\n').join('')+'ORIGIN\n        1 '+'ACGT'.repeat(250)+'\n//\n',1000,1,200_000],
];
try{
 for(const [name,text,bp,records,features]of cases.filter(c=>!process.argv[2]||c[0]===process.argv[2])){
  const p=active=await browser.newPage({viewport:{width:1920,height:1080}});p.on('pageerror',e=>errors.push(String(e)));console.log('START '+name);
  await p.addInitScript(()=>{
   window.__releaseTrace={messages:[],transactions:[],heap:[]};const trace=window.__releaseTrace;
   const Original=window.Worker;
   window.Worker=class extends Original{
    constructor(...args){super(...args);this.addEventListener('message',e=>{const packet=e.data,d=packet.transport==='snapshot-v1'?packet.reply:packet;trace.messages.push({direction:'reply',at:performance.now(),requestId:d.requestId,status:d.status,operation:d.operation,error:d.error?.code,stage:d.payload?.stage,transport:packet.transport,baseId:packet.baseId,baseFeatures:packet.base?.presentation.features.length,inlineFeatures:d.payload?.presentation?.features?.length});});}
    postMessage(m,...rest){trace.messages.push({direction:'request',at:performance.now(),requestId:m.requestId,operation:m.operation,kind:m.payload?.kind});return super.postMessage(m,...rest);}
   };
   const transaction=IDBDatabase.prototype.transaction;
   IDBDatabase.prototype.transaction=function(stores,...rest){const t=performance.now(),tx=transaction.call(this,stores,...rest);if(rest[0]==='readwrite')tx.addEventListener('complete',()=>trace.transactions.push({at:t,elapsedMs:performance.now()-t,stores:Array.from(typeof stores==='string'?[stores]:stores)}));return tx;};
   setInterval(()=>{if(performance.memory)trace.heap.push({at:performance.now(),used:performance.memory.usedJSHeapSize});},250);
  });
  await p.goto(origin+'/__qa/capture.html');await p.waitForFunction(()=>window.__DNAWALL_TEST__?.helix.capture()?.ready);
  await p.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());
  await p.evaluate(()=>{const a=window.__DNAWALL_TEST__;a.updateSettings({autoTravel:false});a.helix.pause('stress',true);window.__releaseTrace.messages=[];window.__releaseTrace.transactions=[];window.__releaseTrace.heap=[];});
  const payload={sourceFileId:'release-'+name,displayName:'SYNTHETIC-'+name+(features?'.gb':'.fa'),bytes:text};
  const start=performance.now();
  const ticker=setInterval(()=>{p.evaluate(()=>window.__releaseTrace).then(trace=>save(name+'-progress',{candidate,bundleSha,elapsedMs:performance.now()-start,trace})).catch(()=>{});},2000);
  let deadline;
  try{await Promise.race([p.evaluate(async source=>{await window.__DNAWALL_TEST__.setSources([source]);await window.__DNAWALL_TEST__.awaitReady();},payload),new Promise((_,reject)=>{deadline=setTimeout(()=>reject(Error('STRESS_IMPORT_DEADLINE_60S')),60000);})]);}finally{clearInterval(ticker);clearTimeout(deadline);}
  const elapsedMs=performance.now()-start;
  const fields=await p.evaluate(()=>{const a=window.__DNAWALL_TEST__,m=a.model();return {records:m.records,totalBp:m.records.reduce((s,r)=>s+r.lengthBp,0),featureCount:m.features.length,annotation:m.annotation,composition:m.composition,window:m.detail,state:a.view(),trace:window.__releaseTrace};});
  assert.equal(fields.records.length,records);assert.equal(fields.totalBp,bp);assert.equal(fields.annotation?.featureCount??fields.featureCount,features);
  await p.evaluate(()=>{window.__releaseTrace.messages=[];});
  const queries=[];
  for(let i=0;i<30;i++)queries.push(await p.evaluate(async ({i,features})=>{const a=window.__DNAWALL_TEST__,start=performance.now();await a.helix.seek(100+i%5);if(a.model().features.length!==features)throw Error('QUERY_LOST_FEATURES');return performance.now()-start;},{i,features}));
  const queryTrace=await p.evaluate(()=>window.__releaseTrace.messages),cached= queryTrace.filter(x=>x.direction==='request'&&x.operation==='queryWindow').slice(-30).map(q=>{const end=queryTrace.find(x=>x.direction==='reply'&&x.requestId===q.requestId&&x.status==='success');return end?end.at-q.at:null;}).filter(x=>x!==null).sort((a,b)=>a-b);
  const sorted=queries.slice().sort((a,b)=>a-b),report={candidate,bundleSha,name,synthetic:true,generator:'scripts/check-release-stress.mjs',sourceSha256:createHash('sha256').update(text).digest('hex'),sourceBytes:Buffer.byteLength(text),elapsedMs,scope:'Real production Worker and IndexedDB; total includes input transport, parse, store, tiles, analysis, view and font readiness. Cached-query times measure Worker request to success; action times also include 100ms UI throttle, rendering and query. Main-page sampled JS heap only; browser/worker/OS peak NOT_TESTED.',fields,queryTrace,cachedQueryMs:cached,queryP50Ms:cached[Math.floor(cached.length*.5)],queryP95Ms:cached[Math.floor(cached.length*.95)],actionMs:queries,actionP50Ms:sorted[Math.floor(sorted.length*.5)],actionP95Ms:sorted[Math.floor(sorted.length*.95)]};
  save(name,report);results.push({name,status:cached.length===30&&report.queryP95Ms<=100?'PASS':'FAIL',elapsedMs,p50:report.queryP50Ms,p95:report.queryP95Ms});console.log(JSON.stringify(results.at(-1)));
  assert.equal(cached.length,30,'all cached queries must complete');assert.ok(report.queryP95Ms<=100,'cached query p95 must be <=100ms');
  if(features||name==='20Mb')await p.screenshot({path:join(out,name+'.png')});await p.close();
 }
 assert.equal(errors.length,0);
}catch(e){save((process.argv[2]??'all')+'-failure',{candidate,bundleSha,error:String(e.stack??e),errors});throw e;}
finally{save((process.argv[2]??'all')+'-results',{candidate,bundleSha,results,errors});await Promise.race([browser.close(),new Promise(r=>setTimeout(r,5000))]);server.close();}
