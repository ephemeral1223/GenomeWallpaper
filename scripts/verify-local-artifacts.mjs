import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,relative} from 'node:path';
import {repo,inside,index,sha,files} from './release-files.mjs';
const args=process.argv.slice(2),id=args[args.indexOf('--id')+1];
assert.ok(args.includes('--id')&&/^[a-z0-9-]{1,64}$/.test(id),'Use --id candidate-id');
const root=inside(join(repo,'dist/release',id),join(repo,'dist/release'));
const out=args.includes('--out')?inside(join(repo,args[args.indexOf('--out')+1]),join(repo,'reports')):join(repo,'reports/native-portable-2026-11-04');mkdirSync(out,{recursive:true});
const json=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const result={candidate:id,scope:'Artifact integrity and privacy exclusions only; not platform acceptance',generatedAtUtc:new Date().toISOString(),checks:[],privacyHits:[],filesScanned:0,status:'FAIL',g7:'INCOMPLETE'};
const check=(id,fn)=>{fn();result.checks.push({id,status:'PASS'});};
try{
 const m=json(join(root,'release-manifest.json'));assert.equal(m.candidate,id);result.bundleSha256=m.bundleSha256;
 check('source-index',()=>{assert.equal(sha(join(root,'source-index.json')),m.sourceIndexSha256);const s=json(join(root,'source-index.json'));for(const f of [...s.inputs,...s.sourceFiles])assert.equal(sha(inside(join(repo,f.path),repo)),f.sha256,f.path);});
 for(const [host,a] of Object.entries(m.artifacts)){
  const dir=inside(join(repo,a.root),join(repo,'dist')),web=host==='portable'?join(dir,'web'):dir;
  check(host+'-file-index',()=>assert.deepEqual(index(dir),a.fileIndex));
  check(host+'-entries-licenses',()=>{
   for(const f of [a.entry,'README.zh-CN.md','THIRD-PARTY-NOTICES.md','PROJECT-RIGHTS.txt','samples/pbr322-j01749.1.gb','samples/provenance.json'])assert.ok(existsSync(join(dir,f)),host+'/'+f);
   for(const f of ['index.html','theme.css','assets/app.js','assets/science-worker.js','assets/core-job.js','assets/LICENSE-three.txt','assets/LICENSE-fflate.txt','fonts/LICENSE-Rajdhani-OFL.txt','fonts/LICENSE-IBMPlexMono-OFL.txt','fonts/LICENSE-NotoSansSC-OFL.txt'])assert.ok(existsSync(join(web,f)),host+'/'+f);
   assert.equal(sha(join(web,'assets/app.js')),m.bundleSha256);
   assert.equal(sha(join(dir,'samples/pbr322-j01749.1.gb')),m.sample.sha256);
   assert.ok(!existsSync(join(web,'capture.html')));assert.ok(!readFileSync(join(web,'index.html'),'utf8').includes('data-capture'));
   if(host==='portable'){
    const p=json(join(dir,'package-manifest.json'));assert.equal(p.runtimeBundled,true);assert.equal(p.fixedRuntimeVersion,m.versions.fixedRuntime);
    assert.deepEqual(index(dir,['package-manifest.json']).map(f=>({path:f.path,byteLength:f.bytes,sha256:f.sha256})),p.fileIndex);
    for(const f of ['coreclr.dll','runtime/msedgewebview2.exe','licenses/component-index.json'])assert.ok(existsSync(join(dir,f)));
   }
  });
  check(host+'-privacy-exclusions',()=>{
   for(const path of files(dir)){
    const rel=relative(dir,path).replaceAll('\\','/');result.filesScanned++;
    if(/(?:^|\/)(?:node_modules|\.git|\.local|user-data|logs|temp)(?:\/|$)|(?:^|\/)(?:pairing|bridge|current|settings)\.json$|\.dnawall$|\.pdb$|capture\.html$|\.map$/i.test(rel))result.privacyHits.push({host,path:rel,category:'forbidden-artifact'});
    if(/\.(?:json|txt|md|html|css|js|cmd|ps1|mjs)$/i.test(rel)||rel==='GenomeWallpaper.Host.dll'){
     const raw=readFileSync(path),texts=[raw.toString('utf8'),...(rel.endsWith('.dll')?[raw.toString('utf16le')]:[])];
     for(const text of texts){
      if(/(?:[a-z]:\\(?:users|deepseek)\\|\/Users\/|\/home\/[^/]+\/)/i.test(text))result.privacyHits.push({host,path:rel,category:'private-machine-path'});
      if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{25,}|sk-(?:proj-)?[A-Za-z0-9_-]{30,}/.test(text))result.privacyHits.push({host,path:rel,category:'credential-pattern-redacted'});
     }
    }
   }
   assert.equal(result.privacyHits.filter(x=>x.host===host).length,0,'Privacy exclusion failure');
  });
 }
 check('archive-hashes-membership',()=>{
  const a=json(join(root,'archives.json'));assert.equal(a.candidate,id);assert.equal(a.archives.length,Object.keys(m.artifacts).length);
  for(const z of a.archives){assert.equal(sha(inside(join(root,z.path),root)),z.sha256);assert.deepEqual(z.entries.slice().sort((a,b)=>a.path.localeCompare(b.path)),m.artifacts[z.host].fileIndex.slice().sort((a,b)=>a.path.localeCompare(b.path)));}
 });
 result.status='PASS';
}catch(error){result.error=error.message;process.exitCode=1;}
writeFileSync(join(out,'artifact-integrity.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({candidate:id,status:result.status,checks:result.checks.length,privacyHits:result.privacyHits.length,g7:result.g7,error:result.error}));
