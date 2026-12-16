/** Verify the scoped Chinese/theme delivery without rewriting historical packages. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync,readdirSync,statSync,writeFileSync } from 'node:fs';
import { resolve,join,relative } from 'node:path';
const repo=resolve(import.meta.dirname,'..'),out=join(repo,'reports/chinese-theme-fix-2026-11-04/evidence');
const read=path=>readFileSync(join(repo,path),'utf8');
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const entry=path=>({path:relative(repo,path).replaceAll('\\','/'),bytes:statSync(path).size,sha256:hash(path)});
const walk=path=>readdirSync(path,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(path,e.name)):[join(path,e.name)]);
const layout=JSON.parse(read('reports/chinese-theme-fix-2026-11-04/evidence/after/results.json'));
assert.equal(layout.results.length,6);assert.deepEqual(layout.errors,[]);
for(const scenario of layout.results){
  assert.deepEqual(scenario.bounds,{heads:[],svg:[],cards:[],panels:[]});
  if(scenario.theme)assert.equal(Object.keys(scenario.theme.original).length,13);
}
const controls=JSON.parse(read('reports/chinese-theme-fix-2026-11-04/evidence/live-controls/results.json'));
assert.equal(controls.checks.length,47);assert.ok(controls.checks.every(c=>c.status==='PASS'));assert.deepEqual(controls.errors,[]);
const webLog=read('reports/chinese-theme-fix-2026-11-04/evidence/web-tests.log').replace(/\x1b\[[0-9;]*m/g,'');
assert.match(webLog,/Tests\s+201 passed/);
const we=join(repo,'dist/we'),preview=join(repo,'.tools/web-js');
for(const name of ['app.js','science-worker.js','core-job.js'])assert.equal(hash(join(we,'assets',name)),hash(join(preview,'assets',name)));
assert.equal(readFileSync(join(we,'theme.css'),'utf8'),readFileSync(join(preview,'apps/web/src/theme/theme.css'),'utf8').replaceAll("url('/fonts/","url('./fonts/"));
const launch=read('preview/start-g0.ps1');assert.ok(launch.includes('dist/portable/012/GenomeWallpaper.Host.exe')&&launch.includes("$assetsPath = Join-Path $previewRoot 'dist/we'"));
const paths=['apps/web/src/theme/color-theme.ts','apps/web/src/theme/theme.css','apps/web/src/ui/dom.ts','apps/web/src/main.ts','apps/web/src/helix/renderer.ts','apps/web/src/hud/capacity.ts','apps/web/src/hud/render-main.ts','apps/web/src/hud/render-shell.ts','apps/web/src/hud/i18n.ts','apps/web/test/color-theme.test.ts','scripts/check-theme-layout.mjs','scripts/check-color-views.mjs','scripts/index-chinese-theme.mjs','package.json','README.md','preview/README.md','docs/STATUS.md','docs/visual-spec.md','reports/chinese-theme-fix-2026-11-04/README.md','docs/context/context-2026-11-04-03.md','docs/context/continuity.md'];
writeFileSync(join(out,'source-index.json'),JSON.stringify({generatedAt:new Date().toISOString(),note:'Scoped source snapshot; no Git history is available.',files:paths.map(p=>entry(join(repo,p)))},null,2));
writeFileSync(join(out,'artifact-verification.json'),JSON.stringify({generatedAt:new Date().toISOString(),previewAndWeBundlesMatch:true,previewAndWeCssMatch:true,chineseLayoutScenarios:6,themeSamplesPerSize:13,webTestsPassed:201,liveControlsPassed:47,g0:{host:'012',assets:'dist/we',nativeCodeChanged:false,nativeUiTested:false},newPortableBuildAttempted:false,historicalPortable012WebUpdated:false,files:walk(we).map(entry)},null,2));
console.log('Verified Chinese/theme evidence, scoped hashes and both preview asset routes.');
