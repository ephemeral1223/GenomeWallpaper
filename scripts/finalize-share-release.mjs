/** Freeze only a standalone candidate. Preserve daily pages and every old release. */
import assert from 'node:assert/strict';
import { readFileSync,writeFileSync,mkdirSync,cpSync,existsSync } from 'node:fs';
import { join,relative } from 'node:path';
import { repo,inside,index,sha } from './release-files.mjs';
const args=process.argv.slice(2),id=args[args.indexOf('--id')+1];
assert.ok(args.includes('--id')&&/^[a-z0-9-]{1,64}$/.test(id),'Use --id candidate-id');
const json=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const put=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2)+'\n');
const portable=inside(join(repo,'dist/portable',id),join(repo,'dist/portable'));
const root=inside(join(repo,'dist/release',id),join(repo,'dist/release'));
assert.ok(!existsSync(root),'Preserve previous frozen release');
const p=json(join(portable,'package-manifest.json'));
assert.equal(p.runId,id);assert.equal(p.runtimeBundled,true);
const actual=index(portable,['package-manifest.json']),expected=new Map(p.fileIndex.map(f=>[f.path,f]));
assert.equal(actual.length,p.fileIndex.length,'Portable file count changed');
for(const f of actual){const e=expected.get(f.path);assert.ok(e,'Unindexed portable file: '+f.path);assert.equal(f.bytes,e.byteLength,f.path);assert.equal(f.sha256,e.sha256,f.path);}
const motionLabel=args.includes('--motion-label')?args[args.indexOf('--motion-label')+1]:'verified-04';
assert.ok(/^[a-z0-9-]+$/.test(motionLabel),'Invalid motion evidence label');
const motion=json(join(repo,'reports/share-first-2026-11-07/evidence/motion',motionLabel,'results.json'));
const appSha=sha(join(portable,'web/assets/app.js'));
assert.equal(motion.status,'PASS');assert.equal(motion.bundleSha,appSha);
assert.ok(!readFileSync(join(portable,'web/index.html'),'utf8').includes('data-capture'));
for(const name of ['THIRD-PARTY-NOTICES.md','PROJECT-RIGHTS.txt'])cpSync(join(repo,'docs/release',name),join(portable,name));
mkdirSync(join(portable,'samples'),{recursive:true});
for(const name of ['pbr322-j01749.1.gb','provenance.json'])cpSync(join(repo,'tests/fixtures/demo',name),join(portable,'samples',name));
const limitations=[
 'Actual system picker import was confirmed by the user and native commit logs; committed public sample bytes were independently verified',
 'Final ZIP bundled Runtime startup and imported dataset restart evidence are recorded separately; building is insufficient',
 'The user accepted build18 visuals/import and confirmed candidate07 desktop dashboard/locale buttons; this candidate fits the shared layout to the top and side edges while reserving the bottom work area',
 'Plain DNA LOCUS fields do not declare ss-/ds-; the UI explains missing strandedness while retaining computed-complement semantics and unchanged imported data',
 'Native button islands and controller-only language persistence passed scoped owned-window and IPC regressions; this does not establish all desktop or DPI input gates',
 'Historical intermittent native injection compatibility remains open; successful injected runs also exist; no other app is modified or exited automatically',
 'Existing small SVG endpoint text clipping remains at some window sizes; no new clipping versus the previous candidate',
 'Wallpaper Engine dashboard and motion user feedback remain FAIL; no new WE candidate',
 'The new edge layout and bottom-taskbar geometry passed browser checks; actual attached appearance, multi-monitor/DPI, clean machine and lifecycle gates remain open',
 'Original project license has not been selected; no public publication'
];
put(join(portable,'candidate.json'),{candidate:id,purpose:'standalone-local-review-candidate',status:'INCOMPLETE_NOT_RELEASED',appBundleSha256:appSha,ownerLicense:'NOT_SELECTED',limitations});
p.releaseFinalized=true;
p.fileIndex=index(portable,['package-manifest.json']).map(f=>({path:f.path,byteLength:f.bytes,sha256:f.sha256}));
put(join(portable,'package-manifest.json'),p);
mkdirSync(root,{recursive:true});
const sourceRoots=['apps/web/src','apps/web/test','apps/web/public','packages/core/src','scripts','apps/windows/GenomeWallpaper.Host','apps/windows/GenomeWallpaper.Host.Tests'];
const sourceFiles=sourceRoots.flatMap(base=>index(join(repo,base)).filter(f=>!/(?:^|\/)(?:bin|obj)(?:\/|$)/.test(f.path)).map(f=>({...f,path:base+'/'+f.path}))).sort((a,b)=>a.path.localeCompare(b.path));
const inputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','global.json','native-dependencies.json','apps/windows/GenomeWallpaper.Host/packages.lock.json','tests/fixtures/demo/pbr322-j01749.1.gb','tests/fixtures/demo/provenance.json'].map(path=>({path,sha256:sha(join(repo,path))}));
put(join(root,'source-index.json'),{candidate:id,git:'not initialized',inputs,sourceFiles});
const native=json(join(repo,'native-dependencies.json'));
put(join(root,'release-manifest.json'),{
 schemaVersion:1,purpose:'standalone-review-file-index',candidate:id,status:'INCOMPLETE_NOT_RELEASED',generatedAtUtc:new Date().toISOString(),
 bundleSha256:appSha,sourceIndexSha256:sha(join(root,'source-index.json')),inputs,sample:json(join(repo,'tests/fixtures/demo/provenance.json')),
 versions:{app:json(join(repo,'package.json')).version,sdk:native.sdk.version,webView2Sdk:native.webView2Sdk.version,fixedRuntime:native.fixedRuntime.version,frameworks:p.frameworks},
 limitations,artifacts:{portable:{root:relative(repo,portable).replaceAll('\\','/'),entry:'start-controller.cmd',fileIndex:index(portable)}}
});
console.log('Frozen standalone candidate '+id+'; acceptance remains INCOMPLETE.');
