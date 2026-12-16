import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {repo} from './release-files.mjs';
import {serve,chromium,candidate,bundleSha,qaPage} from './release-browser-lib.mjs';
const out=join(repo,process.env.DNAWALL_SCIENCE_OUT??'reports/task-09/evidence/science');mkdirSync(out,{recursive:true});
const {server,origin}=await serve(),browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const p=await qaPage(browser,origin);
 const sample=await p.evaluate(()=>{const m=window.__DNAWALL_TEST__.model();return {datasetId:m.datasetId,datasetRevision:m.datasetRevision,recordId:m.recordId,lengthBp:m.lengthBp,topology:m.topology,strandedness:m.strandedness,featureCount:m.featureCount,annotations:m.annotation,composition:m.composition,enzymeCatalogVersion:m.enzymeCatalogVersion,restrictions:m.restrictions,orfEnabled:window.__DNAWALL_TEST__.settings().orfEnabled};});
 assert.equal(sample.lengthBp,4361);assert.equal(sample.topology,'circular');assert.equal(sample.strandedness,'unknown');assert.equal(sample.featureCount,50);
 assert.deepEqual(sample.composition.counts,{lengthBp:4361,a:983,c:1210,g:1134,t:1034,ambiguous:0});
 const checks=[];
 for(const [name,text]of [['short-all-N','>SYNTHETIC_short\nNNN\n'],['unannotated','>SYNTHETIC_no_annotations\nACGTACGT\n']]){
  await p.evaluate(async text=>{const a=window.__DNAWALL_TEST__;await a.setSources([{sourceFileId:'synthetic',displayName:'SYNTHETIC.fa',bytes:text}]);await a.awaitReady();},text);
  const result=await p.evaluate(()=>{const a=window.__DNAWALL_TEST__,m=a.model();return {state:a.view(),lengthBp:m.lengthBp,annotation:m.annotation,composition:m.composition,detail:m.detail,strandedness:m.strandedness};});
  assert.equal(result.annotation.annotationStatus,'notProvided');assert.equal(result.annotation.geneCount,null);assert.equal(result.annotation.cdsCount,null);
  if(name==='short-all-N'){assert.equal(result.lengthBp,3);assert.equal(result.detail.sequence,'NNN');assert.equal(result.composition.gcFraction.value,null);}
  checks.push({name,status:'PASS',result});
 }
 const report={candidate,bundleSha,sourceFileSha256:'7660b0fe95a91d492b102192dc72924508a69fda762988aa0923b3d5cc2073f6',gcDefinition:'(G+C)/(A+C+G+T); ambiguous excluded',browser:{status:'PASS',scope:'Actual production-bundle Worker in Edge browser QA wrapper',sample},we:{status:'NOT_TESTED',note:'WE bytes equal browser scientific bundle; actual WE host fields not observed'},native:{status:'BLOCKED',note:'Bundled Runtime failed renderer startup; no scientific fields claimed'},boundaryChecks:checks};
 writeFileSync(join(out,'comparison.json'),JSON.stringify(report,null,2));
}finally{await browser.close();server.close();}
