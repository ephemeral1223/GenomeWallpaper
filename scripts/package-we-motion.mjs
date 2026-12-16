/** Freeze, audit and archive only the tested web revision; preserve old releases. */
import assert from 'node:assert/strict';
import {cpSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {zipSync,unzipSync} from 'fflate';
import {repo,inside,index,sha} from './release-files.mjs';

const id='we-motion-20261105-01', basedOn='desktop-20261104-04';
const stage=inside(join(repo,'dist/candidates',id+'-final3'),join(repo,'dist'));
const root=inside(join(repo,'dist/release',id),join(repo,'dist/release'));
const backup=inside(join(repo,'dist/revisions',id),join(repo,'dist/revisions'));
const evidence=join(repo,'reports/we-motion-2026-11-05/evidence');
const json=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const put=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2)+'\n');
assert.ok(!existsSync(root)&&!existsSync(backup),'Preserve existing release or backup; do not overwrite');
const browser=json(join(evidence,'browser/results.json'));
assert.equal(browser.status,'PASS');assert.equal(browser.checks.length,48);
const artifacts={};
for(const host of ['we','preview']){
  assert.equal(sha(join(stage,host,'assets/app.js')),browser.bundleSha);
  assert.ok(!readFileSync(join(stage,host,'index.html'),'utf8').includes('data-capture'));
  index(join(stage,host)); index(join(repo,'dist',host));
  assert.equal(sha(join(repo,'dist',host,'assets/app.js')),json(join(repo,'dist/release',basedOn,'release-manifest.json')).bundleSha256,'Unexpected daily assets');
}
mkdirSync(root,{recursive:true});
for(const host of ['we','preview']){
  const dir=join(root,host);cpSync(join(stage,host),dir,{recursive:true});
  for(const name of ['THIRD-PARTY-NOTICES.md','PROJECT-RIGHTS.txt'])cpSync(join(repo,'docs/release',name),join(dir,name));
  cpSync(join(repo,'docs/release',host==='we'?'WE-SMOOTH-TEST.zh-CN.md':'USER-GUIDE.zh-CN.md'),join(dir,'README.zh-CN.md'));
  if(host==='we'){
    cpSync(join(repo,'docs/release/WE-SMOOTH-TEST.zh-CN.md'),join(dir,'WE-TEST.zh-CN.md'));
    cpSync(join(repo,'docs/release/WALLPAPER-ENGINE-MANUAL.zh-CN.md'),join(dir,'WE-MANUAL.zh-CN.md'));
    const p=json(join(dir,'project.json'));p.title='GenomeWallpaper - Smooth 20261105';p.description='Continuous slow DNA travel and plain-page dashboard. Local DNA import; no companion. Actual WE crash retest pending.';put(join(dir,'project.json'),p);
  }
  mkdirSync(join(dir,'samples'));
  for(const name of ['pbr322-j01749.1.gb','provenance.json'])cpSync(join(repo,'tests/fixtures/demo',name),join(dir,'samples',name));
  put(join(dir,'candidate.json'),{candidate:id,basedOn,scope:'web feedback revision only',host,appBundleSha256:browser.bundleSha,status:'ACTUAL_WE_RETEST_PENDING_G7_INCOMPLETE'});
  artifacts[host]={root:`dist/release/${id}/${host}`,fileIndex:index(dir)};
}
const privacyHits=[];
for(const [host,artifact] of Object.entries(artifacts))for(const f of artifact.fileIndex){
  if(/(?:^|\/)(?:node_modules|\.git|\.local|user-data|logs|temp)(?:\/|$)|\.pdb$|\.map$|\.dnawall$|capture\.html$/i.test(f.path))privacyHits.push({host,path:f.path,category:'excluded-file'});
  if(/\.(?:json|txt|md|html|css|js|cmd|mjs)$/i.test(f.path)){
    const text=readFileSync(join(repo,artifact.root,f.path),'utf8');
    if(/(?:[a-z]:\\(?:users|deepseek)\\|\/Users\/|\/home\/[^/]+\/)/i.test(text))privacyHits.push({host,path:f.path,category:'machine-path'});
    if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{25,}|sk-(?:proj-)?[A-Za-z0-9_-]{30,}/.test(text))privacyHits.push({host,path:f.path,category:'credential-pattern-redacted'});
  }
}
put(join(evidence,'artifact-privacy.json'),{candidate:id,status:privacyHits.length?'FAIL':'PASS',filesScanned:Object.values(artifacts).reduce((n,a)=>n+a.fileIndex.length,0),privacyHits});assert.equal(privacyHits.length,0);
const sourceFiles=['apps/web/src','apps/web/test','apps/web/public','packages/core/src','scripts'].flatMap(base=>index(join(repo,base)).map(f=>({...f,path:base+'/'+f.path})));
put(join(root,'source-index.json'),{candidate:id,sourceFiles});
put(join(root,'web-update-manifest.json'),{candidate:id,basedOn,scope:'WE dashboard and continuous travel web revision only; no portable rebuild',appBundleSha256:browser.bundleSha,sourceIndexSha256:sha(join(root,'source-index.json')),artifacts,status:'G7_INCOMPLETE',limitations:['Actual WE dashboard crash outcome pending','Actual WE file selection and cache restart pending','No new native or full platform acceptance; no public publication']});
mkdirSync(join(root,'archives'));const archives=[];
for(const [host,artifact] of Object.entries(artifacts)){
  const source=join(repo,artifact.root);
  const bytes=zipSync(Object.fromEntries(artifact.fileIndex.map(f=>[f.path,new Uint8Array(readFileSync(join(source,f.path)))])),{level:6});
  const name=`GenomeWallpaper-${id}-${host}.zip`,path=join(root,'archives',name);writeFileSync(path,bytes);
  const entries=unzipSync(bytes);assert.equal(Object.keys(entries).length,artifact.fileIndex.length);
  for(const f of artifact.fileIndex)assert.equal(createHash('sha256').update(entries[f.path]).digest('hex'),f.sha256,f.path);
  archives.push({host,path:'archives/'+name,bytes:bytes.length,sha256:sha(path),membersVerified:artifact.fileIndex.length});
}
put(join(root,'archives.json'),{candidate:id,archives});
writeFileSync(join(root,'archives/SHA256SUMS.txt'),archives.map(a=>a.sha256+'  '+basename(a.path)).join('\n')+'\n');
mkdirSync(backup,{recursive:true});
for(const host of ['we','preview']){
  const target=inside(join(repo,'dist',host),join(repo,'dist'));
  cpSync(target,join(backup,host),{recursive:true});assert.deepEqual(index(target),index(join(backup,host)));
  rmSync(target,{recursive:true});cpSync(join(root,host),target,{recursive:true});assert.deepEqual(index(target),artifacts[host].fileIndex);
}
put(join(evidence,'artifact-integrity.json'),{candidate:id,status:'PASS',scope:'Source / frozen and daily member hashes / ZIP decompressed members only; not G7',bundleSha256:browser.bundleSha,archives,backup:'dist/revisions/'+id});
console.log(JSON.stringify({candidate:id,status:'PASS_WEB_PACKAGE_ONLY',sha:browser.bundleSha,archives,g7:'INCOMPLETE'}));
