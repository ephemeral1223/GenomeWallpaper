import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,mkdirSync,cpSync,lstatSync} from 'node:fs';
import {join,relative} from 'node:path';
import {repo,inside,index,sha} from './release-files.mjs';
const args=process.argv.slice(2),id=args[args.indexOf('--id')+1];
if(!args.includes('--id')||!/^[a-z0-9-]{1,64}$/.test(id))throw Error('Use --id candidate-id');
const root=inside(join(repo,'dist/release',id),join(repo,'dist/release'));
const roots={we:join(root,'we'),preview:join(repo,'dist/preview'),portable:join(repo,'dist/portable',id)};
const json=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const put=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2)+'\n');
const portableManifest=json(join(roots.portable,'package-manifest.json'));
assert.equal(portableManifest.runId,id);
const appSha=sha(join(roots.preview,'assets/app.js'));
for(const [host,directory]of Object.entries(roots)){
 assert.equal(sha(join(directory,host==='portable'?'web/assets/app.js':'assets/app.js')),appSha);
 inside(directory,join(repo,'dist'));index(directory);
 for(const [from,to]of [['docs/release/USER-GUIDE.zh-CN.md','README.zh-CN.md'],['docs/release/THIRD-PARTY-NOTICES.md','THIRD-PARTY-NOTICES.md'],['docs/release/PROJECT-RIGHTS.txt','PROJECT-RIGHTS.txt']])cpSync(join(repo,from),join(directory,to));
 mkdirSync(join(directory,'samples'),{recursive:true});
 for(const file of ['pbr322-j01749.1.gb','provenance.json'])cpSync(join(repo,'tests/fixtures/demo',file),join(directory,'samples',file));
 if(host==='portable'){
  writeFileSync(join(directory,'start-controller.cmd'),'@echo off\r\n"%~dp0GenomeWallpaper.Host.exe" --companion %*\r\n');
  writeFileSync(join(directory,'start-wallpaper.cmd'),'@echo off\r\n"%~dp0GenomeWallpaper.Host.exe" --desktop %*\r\n');
 }
 put(join(directory,'candidate.json'),{purpose:'local-review-candidate',candidate:id,status:'G7_NOT_RELEASED',appBundleSha256:appSha,ownerLicense:'NOT_SELECTED',host,readme:'README.zh-CN.md'});
}
// Preserve publish metadata and refresh its index after adding distribution notices.
portableManifest.releaseFinalized=true;
portableManifest.fileIndex=index(roots.portable,['package-manifest.json']).map(f=>({path:f.path,byteLength:f.bytes,sha256:f.sha256}));
put(join(roots.portable,'package-manifest.json'),portableManifest);
const native=json(join(repo,'native-dependencies.json'));
const dependencies=Object.fromEntries(['three','fflate','@fontsource/rajdhani','@fontsource/ibm-plex-mono','@fontsource/noto-sans-sc','typescript','vitest'].map(name=>[name,json(join(repo,'node_modules',name,'package.json')).version]));
const inputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','global.json','native-dependencies.json','apps/windows/GenomeWallpaper.Host/packages.lock.json','tests/fixtures/demo/pbr322-j01749.1.gb','tests/fixtures/demo/provenance.json'].map(path=>({path,sha256:sha(join(repo,path))}));
const sourceRoots=['apps/web/src','apps/web/public','packages/core/src'];
const sourceFiles=sourceRoots.flatMap(p=>index(join(repo,p)).map(f=>({...f,path:p+'/'+f.path})));
for(const f of index(join(repo,'apps/windows/GenomeWallpaper.Host')).filter(f=>!f.path.startsWith('bin/')&&!f.path.startsWith('obj/')))sourceFiles.push({...f,path:'apps/windows/GenomeWallpaper.Host/'+f.path});
sourceFiles.push(...index(join(repo,'scripts')).map(f=>({...f,path:'scripts/'+f.path})));
sourceFiles.sort((a,b)=>a.path.localeCompare(b.path));
put(join(root,'source-index.json'),{candidate:id,git:'not available',inputs,sourceFiles});
const manifest={schemaVersion:1,purpose:'application-release-file-index',candidate:id,status:'CANDIDATE_G7_NOT_RELEASED',generatedAtUtc:new Date().toISOString(),platform:'windows-x64 / Wallpaper Engine web / HTTP browser preview',versions:{app:json(join(repo,'package.json')).version,core:json(join(repo,'packages/core/package.json')).version,importer:'0.2.0',protocol:1,enzymeCatalog:'fixed-v1',enzymeCatalogDate:'2026-10-31',node:process.version,...dependencies,sdk:native.sdk.version,webView2Sdk:native.webView2Sdk.version,fixedRuntime:native.fixedRuntime.version,frameworks:portableManifest.frameworks},bundleSha256:appSha,inputs,sourceIndexSha256:sha(join(root,'source-index.json')),sample:json(join(repo,'tests/fixtures/demo/provenance.json')),limitations:['G0/G6 physical host gates not accepted','20Mb browser query timeout and dense-feature latency unresolved','Project public distribution license not selected','Browser QA is not actual WE/native desktop testing'],selfReference:'This external manifest is not inside the three artifacts. Native package-manifest excludes its own file only. ZIP hashes in archives.json.',artifacts:Object.fromEntries(Object.entries(roots).map(([host,dir])=>[host,{root:relative(repo,dir).replaceAll('\\','/'),entry:host==='portable'?'start-controller.cmd':host==='preview'?'start-preview.cmd':'index.html',fileIndex:index(dir)}]))};
put(join(root,'release-manifest.json'),manifest);
console.log('Finalized local candidate '+id+'; not a G7 pass.');
