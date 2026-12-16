import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,relative,extname} from 'node:path';
import {repo,inside,index,sha,files} from './release-files.mjs';
const args=process.argv.slice(2),id=args[args.indexOf('--id')+1];
if(!args.includes('--id')||!/^[a-z0-9-]{1,64}$/.test(id))throw Error('Use release:verify -- --id candidate-id');
const out=join(repo,'reports/task-09/evidence');mkdirSync(out,{recursive:true});
const root=inside(join(repo,'dist/release',id),join(repo,'dist/release'));
const json=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const checks=[],blockers=[],privacy={candidate:id,scope:'All artifact names and text payloads; original host DLL UTF8/UTF16 path/secret scan. Official Microsoft runtime binaries checked by pinned build hashes and original notices, not arbitrary binary-string heuristics.',hits:[],filesScanned:0,allowlist:['NCBI J01749.1 public snapshot + provenance','Original Microsoft runtime/SDK notices and relative build provenance','Dormant test functions in shared bundle; no shipped capture HTML or enabling flag'],privateUserDataIncluded:false};
const check=(name,run)=>{run();checks.push({name,status:'PASS'});console.log('PASS '+name);};
let bundle;
try{
 const m=json(join(root,'release-manifest.json'));assert.equal(m.candidate,id);assert.equal(m.purpose,'application-release-file-index');bundle=m.bundleSha256;
 check('source-and-lock-hashes',()=>{
  assert.equal(sha(join(root,'source-index.json')),m.sourceIndexSha256);
  const source=json(join(root,'source-index.json'));
  for(const item of [...m.inputs,...source.sourceFiles])assert.equal(sha(inside(join(repo,item.path),repo)),item.sha256,item.path);
 });
 for(const host of ['we','preview','portable']){
  const a=m.artifacts[host],dir=inside(join(repo,a.root),join(repo,'dist'));
  check(host+'-full-file-index',()=>assert.deepEqual(index(dir),a.fileIndex));
  const web=host==='portable'?join(dir,'web'):dir;
  check(host+'-local-entries-runtime-and-licenses',()=>{
   for(const f of [a.entry,'README.zh-CN.md','THIRD-PARTY-NOTICES.md','PROJECT-RIGHTS.txt','samples/pbr322-j01749.1.gb','samples/provenance.json'])assert.ok(existsSync(join(dir,f)),host+'/'+f);
   for(const f of ['index.html','theme.css','assets/app.js','assets/science-worker.js','assets/core-job.js','assets/LICENSE-three.txt','assets/LICENSE-fflate.txt','fonts/LICENSE-Rajdhani-OFL.txt','fonts/LICENSE-IBMPlexMono-OFL.txt','fonts/LICENSE-NotoSansSC-OFL.txt'])assert.ok(existsSync(join(web,f)),host+'/'+f);
   const html=readFileSync(join(web,'index.html'),'utf8');assert.ok(!html.includes('data-capture'));assert.ok(!existsSync(join(web,'capture.html')));
   for(const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)){assert.ok(match[1].startsWith('./'));assert.ok(existsSync(join(web,match[1])));}
   const css=readFileSync(join(web,'theme.css'),'utf8');for(const match of css.matchAll(/url\(['"]?([^'"\)]+)['"]?\)/g)){assert.ok(match[1].startsWith('./'));assert.ok(existsSync(join(web,match[1])));}
   for(const f of ['app.js','science-worker.js','core-job.js'])assert.equal(sha(join(web,'assets',f)),sha(join(repo,'dist/preview/assets',f)));
   assert.equal(sha(join(dir,'samples/pbr322-j01749.1.gb')),m.sample.sha256);
   if(host==='portable'){
    const p=json(join(dir,'package-manifest.json'));assert.equal(p.runId,id);assert.equal(p.runtimeBundled,true);assert.equal(p.fixedRuntimeVersion,m.versions.fixedRuntime);
    assert.ok(existsSync(join(dir,'runtime/msedgewebview2.exe')));assert.ok(existsSync(join(dir,'coreclr.dll')));assert.ok(existsSync(join(dir,'licenses/component-index.json')));
    assert.deepEqual(index(dir,['package-manifest.json']).map(f=>({path:f.path,byteLength:f.bytes,sha256:f.sha256})),p.fileIndex);
   }
  });
  check(host+'-privacy-exclusions',()=>{
   for(const f of files(dir)){
    const rel=relative(dir,f).replaceAll('\\','/');privacy.filesScanned++;
    if(/(?:^|\/)(?:node_modules|\.git|\.local|user-data|logs|temp)(?:\/|$)|(?:^|\/)(?:pairing|bridge|current|settings)\.json$|\.dnawall$|\.pdb$|capture\.html$|\.map$/i.test(rel))privacy.hits.push({host,path:rel,category:'forbidden-artifact'});
    if(/\.(?:json|txt|md|html|css|js|cmd|ps1|mjs)$/i.test(rel)||rel==='GenomeWallpaper.Host.dll'){
     const raw=readFileSync(f),texts=[raw.toString('utf8'),...(rel.endsWith('.dll')?[raw.toString('utf16le')]:[])];
     for(const text of texts){
      if(/(?:[a-z]:\\(?:users|deepseek)\\|\/Users\/|\/home\/[^/]+\/)/i.test(text))privacy.hits.push({host,path:rel,category:'private-machine-path'});
      if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{25,}|sk-(?:proj-)?[A-Za-z0-9_-]{30,}/.test(text))privacy.hits.push({host,path:rel,category:'credential-pattern-redacted'});
     }
    }
   }
   assert.equal(privacy.hits.filter(x=>x.host===host).length,0,host+' privacy exclusion failure (see redacted categories)');
  });
 }
 check('zip-hashes-and-verified-membership',()=>{
  const archives=json(join(root,'archives.json'));assert.equal(archives.candidate,id);assert.equal(archives.archives.length,3);
  for(const a of archives.archives){assert.equal(sha(inside(join(root,a.path),root)),a.sha256);assert.deepEqual(a.entries.slice().sort((x,y)=>x.path.localeCompare(y.path)),m.artifacts[a.host].fileIndex.slice().sort((x,y)=>x.path.localeCompare(y.path)));}
 });
 const evidence=path=>{const p=join(out,path);if(!existsSync(p))return null;const value=json(p);assert.equal(value.candidate,id,path);assert.equal(value.bundleSha??value.bundleSha256,bundle,path);return value;};
 check('current-browser-functional-evidence',()=>{
  const b=evidence('browser/results.json');assert.ok(b);assert.equal(b.errors.length,0);assert.equal(b.external.length,0);
  for(const name of ['production-preview-no-test-hook','file-api-import-real-worker-and-store','failed-import-retains-dataset','cancelled-picker-retains-dataset','preview-restores-file-api-import','saved-public-source-hash','we-import-requires-companion','offline-no-external-request'])assert.ok(b.checks.some(c=>c.name===name&&c.status==='PASS'),name);
 });
 check('current-visual-and-dynamic-evidence',()=>{
  for(const size of ['1920x1080','2560x1440','3840x2160','3440x1440','5120x1440'])for(const locale of ['en','zh-CN']){const name=size+'-'+locale;const s=evidence('browser/'+name+'.json');assert.ok(s?.state.meta.fontsReady&&s.state.meta.stateReady);assert.ok(existsSync(join(out,'browser',name+'.png')));}
  const video=evidence('video/timeline.json');assert.ok(video.timeline.at(-1).now-video.timeline[0].now>=30000);assert.ok(existsSync(join(out,'video/pbr322-rotation-30s.webm')));
 });
 const frames=evidence('performance/frames.json');
 if(!frames||!frames.runs.some(r=>r.viewport.width===1920&&r.seconds>=60&&r.meets1080pTarget))blockers.push('1080p current-bundle 60s frame target missing/failed');
 const soak=evidence('performance/soak.json');
 if(!soak||soak.elapsedSeconds<1800||!soak.stable)blockers.push('30-minute resource/pause evidence missing/failed');
 for(const name of ['20Mb','64records','200kfeatures']){const stress=evidence('stress/'+name+'.json');if(!stress)blockers.push(name+' import evidence missing/failed');else if(!(stress.queryP95Ms<=100))blockers.push(name+' cached-query p95 exceeds 100ms or lacks measurement');}
 const gatesPath=join(repo,'reports/task-09/gates.json');
 const required=['G0','G5','G6','science-cross-host','visual-owner-review','native-bundled-runtime','we-real-host','desktop-real-host','multiscreen-dpi','clean-machine','os-peak-memory','physical-pause-cpu-gpu','owner-project-license'];
 const gates=existsSync(gatesPath)?json(gatesPath):{gates:[]};
 assert.equal(gates.candidate,id,'gate candidate');
 for(const name of required){const gate=gates.gates.find(g=>g.id===name);if(gate?.status!=='PASS')blockers.push(name+': '+(gate?.status??'NOT_TESTED'));}
 writeFileSync(join(out,'privacy-scan.json'),JSON.stringify({...privacy,status:'PASS_EXCLUSIONS',note:'No matching private path/credential values are copied into the report; this scan does not imply a universal secret detector.'},null,2));
 writeFileSync(join(out,'release-verification.json'),JSON.stringify({candidate:id,bundleSha256:bundle,integrity:'PASS',g7:blockers.length?'BLOCKED':'PASS',checks,blockers},null,2));
 console.log('Artifact integrity PASS; G7 '+(blockers.length?'BLOCKED':'PASS'));
 for(const b of blockers)console.log('BLOCKED '+b);
 process.exitCode=blockers.length?2:0;
}catch(e){writeFileSync(join(out,'privacy-scan.json'),JSON.stringify(privacy,null,2));writeFileSync(join(out,'release-verification.json'),JSON.stringify({candidate:id,integrity:'FAIL',g7:'BLOCKED',checks,blockers,error:String(e.message)},null,2));console.error('FAIL '+e.message);process.exitCode=1;}
