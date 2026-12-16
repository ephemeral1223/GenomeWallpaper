import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync} from 'node:fs';
import {join,relative} from 'node:path';
import {repo,inside,index,sha} from './release-files.mjs';

// Freeze a new candidate without rewriting an accepted daily build or old ZIP.
const args=process.argv.slice(2),id=args[args.indexOf('--id')+1];
assert.ok(args.includes('--id')&&/^[a-z0-9-]{1,64}$/.test(id),'Use --id candidate-id');
const root=inside(join(repo,'dist/release',id),join(repo,'dist/release'));
assert.ok(!existsSync(root),'Candidate release directory already exists');
const json=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const put=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2)+'\n');
const portable=inside(join(repo,'dist/portable',id),join(repo,'dist/portable'));
const p=json(join(portable,'package-manifest.json'));
assert.equal(p.runId,id);assert.equal(p.runtimeBundled,true);
const actualFiles=index(portable,['package-manifest.json']);
assert.equal(actualFiles.length,p.fileIndex.length,'Portable file count changed');
const expectedFiles=new Map(p.fileIndex.map(f=>[f.path,f]));
for(const f of actualFiles){const expected=expectedFiles.get(f.path);assert.ok(expected,'Unindexed portable file: '+f.path);assert.equal(f.bytes,expected.byteLength,f.path);assert.equal(f.sha256,expected.sha256,f.path);}
const appSha=sha(join(repo,'dist/preview/assets/app.js'));
assert.equal(sha(join(portable,'web/assets/app.js')),appSha);
assert.equal(sha(join(repo,'dist/we/assets/app.js')),appSha);
mkdirSync(root,{recursive:true});
const roots={portable,we:join(root,'we'),preview:join(root,'preview')};
for(const host of ['we','preview']){index(join(repo,'dist',host));cpSync(join(repo,'dist',host),roots[host],{recursive:true,errorOnExist:true});}
for(const [host,dir] of Object.entries(roots)){
 for(const [source,target] of [[host==='portable'?'PORTABLE.zh-CN.md':'USER-GUIDE.zh-CN.md','README.zh-CN.md'],['THIRD-PARTY-NOTICES.md','THIRD-PARTY-NOTICES.md'],['PROJECT-RIGHTS.txt','PROJECT-RIGHTS.txt']])cpSync(join(repo,'docs/release',source),join(dir,target));
 if(host==='we')cpSync(join(repo,'docs/release/WALLPAPER-ENGINE-MANUAL.zh-CN.md'),join(dir,'WE-TEST.zh-CN.md'));
 mkdirSync(join(dir,'samples'),{recursive:true});
 for(const name of ['pbr322-j01749.1.gb','provenance.json'])cpSync(join(repo,'tests/fixtures/demo',name),join(dir,'samples',name));
 put(join(dir,'candidate.json'),{purpose:'local-review-candidate',candidate:id,status:'G7_NOT_RELEASED',host,appBundleSha256:appSha,ownerLicense:'NOT_SELECTED'});
}
p.releaseFinalized=true;
p.fileIndex=index(portable,['package-manifest.json']).map(f=>({path:f.path,byteLength:f.bytes,sha256:f.sha256}));
put(join(portable,'package-manifest.json'),p);
const sourceRoots=['apps/web/src','apps/web/public','packages/core/src','scripts','apps/windows/GenomeWallpaper.Host','apps/windows/GenomeWallpaper.Host.Tests'];
const sourceFiles=sourceRoots.flatMap(base=>index(join(repo,base)).filter(f=>!/(?:^|\/)(?:bin|obj)(?:\/|$)/.test(f.path)).map(f=>({...f,path:base+'/'+f.path}))).sort((a,b)=>a.path.localeCompare(b.path));
const inputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','global.json','native-dependencies.json','apps/windows/GenomeWallpaper.Host/packages.lock.json','tests/fixtures/demo/pbr322-j01749.1.gb','tests/fixtures/demo/provenance.json'].map(path=>({path,sha256:sha(join(repo,path))}));
put(join(root,'source-index.json'),{candidate:id,git:'not initialized',inputs,sourceFiles});
const native=json(join(repo,'native-dependencies.json'));
put(join(root,'release-manifest.json'),{
 schemaVersion:1,purpose:'application-release-file-index',candidate:id,status:'CANDIDATE_G7_NOT_RELEASED',generatedAtUtc:new Date().toISOString(),
 bundleSha256:appSha,sourceIndexSha256:sha(join(root,'source-index.json')),inputs,sample:json(join(repo,'tests/fixtures/demo/provenance.json')),
 versions:{app:json(join(repo,'package.json')).version,sdk:native.sdk.version,webView2Sdk:native.webView2Sdk.version,fixedRuntime:native.fixedRuntime.version,frameworks:p.frameworks},
 limitations:['Actual final-package validation is recorded separately; build alone is insufficient','Wallpaper Engine, multi-monitor/DPI, clean machine and lifecycle gates remain open','Original project license has not been selected; no public publication'],
 artifacts:Object.fromEntries(Object.entries(roots).map(([host,dir])=>[host,{root:relative(repo,dir).replaceAll('\\','/'),entry:host==='portable'?'start-controller.cmd':host==='preview'?'start-preview.cmd':'index.html',fileIndex:index(dir)}]))
});
console.log('Frozen three local artifacts: '+id+'; G7 remains separate.');
