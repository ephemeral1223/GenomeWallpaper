/** Task06 extension of capture:reference: the existing public harness remains the state source. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

export async function captureHelix({ serve, readPng, webRoot, repoRoot }) {
  const runId = (process.env.DNAWALL_CAPTURE_RUN ?? new Date().toISOString().replace(/[:.]/g,'-')).replace(/[^0-9A-Za-z-]/g,'');
  const out = join(repoRoot,'reports/task-06/runs',runId);mkdirSync(out,{recursive:true});
  let playwright;
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(repoRoot,'.tools/playwright-browsers');
  for (const base of [join(repoRoot,'package.json'),process.env.DNAWALL_PLAYWRIGHT_BASE,join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')].filter(Boolean)) {
    try { playwright=createRequire(base)('playwright');break; } catch {}
  }
  if(!playwright)throw Error('Playwright unavailable; set DNAWALL_PLAYWRIGHT_BASE to a package.json with the installed tool.');
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(repoRoot,'.tools/playwright-browsers');
  const { server,port }=await serve(new Map(),out);
  const browser=await playwright.chromium.launch({channel:'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:1920,height:1080},deviceScaleFactor:1});
  const page=await context.newPage();
  let phase='startup';
  const errors=[];page.on('pageerror',e=>errors.push(e.stack??e.message));
  page.on('console',message=>{if(message.type()==='error'&&!message.text().includes('Failed to load resource')){if(!errors.length)console.error('FIRST_BROWSER_ERROR '+phase+': '+message.text());errors.push(phase+': '+message.text());}});
  page.on('response',response=>{if(response.status()>=400&&!response.url().endsWith('/favicon.ico'))errors.push('HTTP '+response.status()+' '+new URL(response.url()).pathname);});
  const results=[],captures=[],timeline=[];
  const save=(name,value)=>writeFileSync(join(out,name+'.json'),JSON.stringify(value,null,2)+'\n');
  const check=(id,fn)=>{fn();results.push({id,status:'PASS'});};
  const base={fixtureId:'pbr322-j01749.1',recordId:'SYNPBR322',focusBp:99,detailWindowBp:56,contextWindowBp:2048,cameraPreset:'front',cameraAngleRad:0,timeMs:0,seed:1701,locale:'en',viewport:{width:1920,height:1080,deviceScaleFactor:1}};
  const set=async(patch={})=>{const scenario={...base,...patch,viewport:{...base.viewport,...patch.viewport}};phase='set '+scenario.recordId+' '+scenario.viewport.width+'x'+scenario.viewport.height;await page.setViewportSize({width:scenario.viewport.width,height:scenario.viewport.height});await page.evaluate(s=>window.__DNAWALL_TEST__.setScenario(s),scenario);await page.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());};
  const shot=async(name,{expectedBackend='webgl2',target=page}={})=>{
    phase=name;
    await target.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());
    const state=await target.evaluate(stem=>window.__DNAWALL_TEST__.captureState(stem),name);
    assert.equal(state.render.backend,expectedBackend,name);assert.equal(state.state.recordId,state.render.helix.geometry.recordId);
    if(expectedBackend==='webgl2'){assert.equal(state.render.helix.webgl.alpha,true);assert.equal(state.render.helix.webgl.clearColor[3],0);}
    assert.equal(state.dom.clippedText.length,0,`${name}: ${state.dom.clippedText}`);assert.deepEqual(state.dom.overflowing,[],name);
    assert.equal(state.dom.document.overflowX,false);assert.equal(state.dom.document.overflowY,false);
    assert.equal(state.fonts.ready,true);assert.ok(state.fonts.families.every(f=>f.loaded));
    assert.equal(state.render.helix.geometry.bases.length,state.state.detailWindowBp);
    assert.equal(state.render.helix.geometry.instanceCount,state.state.detailWindowBp);
    for(const b of state.render.helix.geometry.mapping){const m=b.rungMatrix;for(let axis=0;axis<3;axis++){assert.ok(Math.abs(m[12+axis]-m[4+axis]/2-b.referencePoint[axis])<1e-6);assert.ok(Math.abs(m[12+axis]+m[4+axis]/2-b.complementPoint[axis])<1e-6);}}
    const {geometry,pairing}=state.render.helix;
    for(const [i,glyph]of pairing.glyphs.entries()){
      const b=geometry.bases[i],expected=/^[AT]$/.test(b.reference)?2:/^[CG]$/.test(b.reference)?3:null;
      assert.equal(glyph.bp,b.bp);assert.equal(glyph.pair,b.reference+'–'+b.complement);
      assert.equal(glyph.count,expected);assert.equal(glyph.radiusNm,expected===3?.020:expected===2?.014:.010);
      assert.equal(glyph.segments.length,geometry.computedComplement||expected===null?6:1);
      assert.equal(glyph.basis,expected===null?'unresolved':geometry.computedComplement?'hypothetical-complement':'canonical-schematic');
      assert.equal(glyph.computed,geometry.computedComplement);
    }
    assert.equal(pairing.segmentCount,pairing.glyphs.reduce((n,g)=>n+g.segments.length,0));
    for(const segment of pairing.segments){
      const glyph=pairing.glyphs.find(g=>g.bp===segment.bp),[a,b]=glyph.segments[segment.dash],m=segment.matrix;
      assert.ok(Math.abs(Math.hypot(m[0],m[1],m[2])-glyph.radiusNm)<1e-7,'actual connector radius');
      assert.ok(Math.abs(Math.hypot(m[8],m[9],m[10])-glyph.radiusNm)<1e-7,'actual connector radius on other axis');
      for(let axis=0;axis<3;axis++){
        assert.ok(Math.abs(m[12+axis]-m[4+axis]/2-a[axis])<1e-6,'actual H-bond start');
        assert.ok(Math.abs(m[12+axis]+m[4+axis]/2-b[axis])<1e-6,'actual H-bond end');
      }
    }
    const main=state.render.helix.views.find(v=>v.id==='main');
    if(!state.render.helix.options.debug&&pairing.visible){
      assert.ok(main.callouts.some(c=>c.bp===state.state.focusBp&&c.visible&&c.lines[0].includes(String(c.bp+1))),'actual focus annotation');
    }
    if(!pairing.visible)assert.ok(main.callouts.every(c=>!c.visible),'hide hypothetical pair annotations');
    assert.ok(state.render.helix.views.length===4&&state.render.helix.views.every(v=>v.datasetRevision===state.state.datasetRevision&&v.viewRevision===state.state.viewRevision&&v.recordId===state.state.recordId));
    // Keep screenshots at the unscaled CSS viewport raster, including CDP DPR
    // simulations. GPU backing-store dimensions are checked independently below.
    await target.screenshot({path:join(out,name+'.png'),scale:'css'});save(name,state);
    const png=readPng(join(out,name+'.png'));assert.equal(png.width,state.scenario.viewport.width);assert.equal(png.height,state.scenario.viewport.height);
    captures.push({name,png,state:name+'.json',screenshotRaster:{scale:'css',width:png.width,height:png.height,devicePixelRatio:state.render.dpr}});console.log('PASS '+name);return state;
  };
  const configure=options=>page.evaluate(o=>window.__DNAWALL_TEST__.helix.configure(o),options);
  const identity=state=>JSON.stringify({state:state.state,model:state.render.helix.geometry.bases.map(b=>[b.bp,b.reference,b.complement,b.featureIds,b.restrictionIds]),panels:state.panels});
  try {
    await page.goto(`http://127.0.0.1:${port}/capture.html`);
    await page.waitForFunction(()=>!!window.__DNAWALL_TEST__,null,{timeout:15000});
    for(const [cameraPreset,cameraAngleRad] of [['front',0],['side',Math.PI/2],['oblique',Math.PI/4]]){await set({cameraPreset,cameraAngleRad});await shot('pbr322-'+cameraPreset);}
    await set();await configure({decorations:false,debug:true});await shot('pbr322-debug-mapping');
    await configure({debug:false});const noParticles=await shot('pbr322-particles-off');
    await configure({decorations:true});const particles=await shot('pbr322-particles-on');
    await configure({showComputedComplement:false});const hiddenComplement=await shot('computed-complement-hidden');check('hide-computed-keeps-science',()=>assert.equal(identity(hiddenComplement),identity(particles)));await configure({showComputedComplement:true});
    check('particles-preserve-science',()=>{assert.equal(identity(noParticles),identity(particles));assert.equal(noParticles.render.helix.particles,0);assert.ok(particles.render.helix.particles>0);});
    await configure({quality:'low'});const low=await shot('pbr322-low');check('quality-preserves-bases',()=>{assert.equal(identity(low),identity(particles));assert.ok(low.render.helix.particles<particles.render.helix.particles);});await configure({quality:'medium'});
    await set({locale:'zh-CN'});await shot('pbr322-zh');
    await set({viewport:{width:3440,height:1440},detailWindowBp:75});await shot('wide-auto-75');
    await set({viewport:{width:5120,height:1440},detailWindowBp:112});await shot('wide-auto-112');
    for(const recordId of ['double56','single56','unknown56','ambiguous7','short1','circular10','linear10','unknown10']){
      const short=recordId==='ambiguous7'?7:recordId==='short1'?1:recordId.endsWith('10')?8:56;
      await set({fixtureId:'helix-boundaries-v1',recordId,focusBp:recordId==='circular10'?0:recordId.endsWith('10')?9:recordId==='ambiguous7'||recordId==='short1'?0:24,detailWindowBp:short});
      const state=await shot('boundary-'+recordId);
      if(recordId==='double56'){
        for(const [cameraPreset,cameraAngleRad]of[['side',Math.PI/2],['oblique',Math.PI/4]]){await set({fixtureId:'helix-boundaries-v1',recordId,focusBp:24,cameraPreset,cameraAngleRad});await shot('double56-'+cameraPreset);}
        await set({fixtureId:'helix-boundaries-v1',recordId,focusBp:42});
        const id=await page.evaluate(()=>window.__DNAWALL_TEST__.model().features.find(f=>f.label==='synthetic negative feature').id);
        await page.evaluate(id=>window.__DNAWALL_TEST__.helix.selectFeature(id),id);const selected=await shot('negative-feature-selected');
        check('negative-feature-selection',()=>assert.deepEqual(selected.render.helix.geometry.bases.filter(b=>b.featureIds.includes(id)&&b.selected).map(b=>b.bp),Array.from({length:14},(_,i)=>34+i)));
      }
      if(recordId==='ambiguous7')check('ambiguous-seven-golden',()=>{assert.equal(state.render.helix.geometry.bases.map(b=>b.reference).join(''),'ACGTRYN');assert.equal(state.render.helix.geometry.bases.map(b=>b.complement).join(''),'TGCAYRN');});
      if(recordId==='circular10')check('origin-order-golden',()=>assert.deepEqual(state.render.helix.geometry.bases.map(b=>b.bp),[7,8,9,0,1,2,3,4]));
      if(recordId==='linear10'||recordId==='unknown10')check(recordId+'-end-golden',()=>assert.deepEqual(state.render.helix.geometry.bases.map(b=>b.bp),[2,3,4,5,6,7,8,9]));
      check(recordId+'-chain-semantics',()=>assert.equal(state.render.helix.geometry.computedComplement,recordId==='single56'||recordId==='unknown56'||recordId==='unknown10'||recordId==='short1'));
    }
    await set({fixtureId:'fixture-unannotated-400',recordId:'seq1'});await shot('unannotated');
    check('pairing-counts-widths-matrices-and-annotations',()=>assert.ok(captures.length>=20,'every captured scene verified real connector widths and matrices, 2/3 counts, focus labels and chain semantics'));
    await set();
    const beforeLoss=await page.evaluate(()=>window.__DNAWALL_TEST__.captureState());
    await page.evaluate(()=>{window.__TEST_WEBGL_LOSS__=document.querySelector('.helix-canvas:not(.helix-canvas--fallback)').getContext('webgl2').getExtension('WEBGL_lose_context');window.__TEST_WEBGL_LOSS__.loseContext();});
    await page.waitForFunction(()=>window.__DNAWALL_TEST__.helix.capture().fallbackReason==='WEBGL_CONTEXT_LOST');
    const fallback=await shot('context-lost-fallback',{expectedBackend:'canvas2d'});
    check('fallback-retains-identity',()=>assert.equal(identity(beforeLoss),identity(fallback)));
    await page.evaluate(()=>window.__TEST_WEBGL_LOSS__.restoreContext());
    await page.waitForFunction(()=>window.__DNAWALL_TEST__.helix.capture().backend==='webgl2'&&window.__DNAWALL_TEST__.helix.capture().fallbackReason===null);
    const restored=await shot('context-restored');check('restore-retains-identity',()=>assert.equal(identity(beforeLoss),identity(restored)));
    const noGl=await context.newPage();await noGl.addInitScript(()=>Object.defineProperty(window,'WebGL2RenderingContext',{value:undefined,configurable:true}));
    await noGl.goto(`http://127.0.0.1:${port}/capture.html`);await noGl.waitForFunction(()=>!!window.__DNAWALL_TEST__);
    await noGl.evaluate(s=>window.__DNAWALL_TEST__.setScenario(s),base);await shot('webgl-unavailable-fallback',{expectedBackend:'canvas2d',target:noGl});await noGl.close();
    const resources=[];
    for(let i=0;i<12;i++){
      await set({fixtureId:'helix-boundaries-v1',recordId:i%2?'double56':'single56',focusBp:24,viewport:i%2?{width:1920,height:1080}:{width:2560,height:1440}});
      resources.push(await page.evaluate(()=>window.__DNAWALL_TEST__.helix.capture().resources));
    }
    check('resource-counts-stable',()=>{assert.equal(resources[1].live,resources[11].live);assert.equal(resources[1].geometries,resources[11].geometries);assert.ok(resources[11].disposed>resources[1].disposed);});save('resources',resources);
    await set();
    const beforeDpi=await page.evaluate(()=>window.__DNAWALL_TEST__.captureState());
    const cdp=await context.newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:2,mobile:false});
    // CDP changes metrics without the OS window notification; deliver that notification explicitly.
    await page.evaluate(()=>window.dispatchEvent(new Event('resize')));
    await page.waitForFunction(()=>devicePixelRatio===2&&window.__DNAWALL_TEST__.helix.capture().renderTarget.pixelRatio===2);
    const dpi2=await shot('dpi-2');check('dpi-retains-science',()=>{assert.equal(identity(beforeDpi),identity(dpi2));assert.equal(dpi2.render.helix.renderTarget.width,3840);assert.equal(dpi2.render.helix.renderTarget.height,2160);});
    save('dpi-simulation',{method:'CDP DPR metrics + explicit resize notification; physical mixed-DPI displays NOT_TESTED',screenshotRaster:'CSS viewport 1920x1080; WebGL backing store asserted separately at 3840x2160',before:beforeDpi.render.helix.renderTarget,after:dpi2.render.helix.renderTarget});
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
    await page.evaluate(()=>window.dispatchEvent(new Event('resize')));
    await page.waitForFunction(()=>devicePixelRatio===1&&window.__DNAWALL_TEST__.helix.capture().renderTarget.pixelRatio===1);await cdp.detach();
    if(!process.argv.includes('--static-only')){
      // Record actual browser frames. The timing assertions below use the actual monotonic clock.
      const videoContext=await browser.newContext({viewport:{width:1920,height:1080},deviceScaleFactor:1,recordVideo:{dir:out,size:{width:1920,height:1080}}});
      const videoPage=await videoContext.newPage();await videoPage.goto(`http://127.0.0.1:${port}/capture.html`);await videoPage.waitForFunction(()=>!!window.__DNAWALL_TEST__);
      await videoPage.evaluate(s=>window.__DNAWALL_TEST__.setScenario(s),base);await videoPage.evaluate(()=>window.__DNAWALL_TEST__.awaitReady());
      const start=await videoPage.evaluate(()=>{window.__DNAWALL_TEST__.helix.run({rotation:true,travel:false});return {now:performance.now(),state:window.__DNAWALL_TEST__.captureState()};});
      const recordStarted=performance.now();
      for(let i=0;i<=30;i++){const sample=await videoPage.evaluate(()=>({now:performance.now(),state:window.__DNAWALL_TEST__.captureState()}));timeline.push(sample);if(i<30)await videoPage.waitForTimeout(Math.max(0,recordStarted+(i+1)*500-performance.now()));}
      await videoPage.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('capture',true));
      const end=await videoPage.evaluate(()=>({now:performance.now(),state:window.__DNAWALL_TEST__.captureState()}));
      check('rotation-science-frozen',()=>{assert.ok(timeline.every(t=>identity(t.state)===identity(start.state)));const elapsed=end.state.render.helix.styleTimeMs-start.state.render.helix.styleTimeMs;const angle=end.state.render.helix.cameraAngleRad-start.state.render.helix.cameraAngleRad;assert.ok(elapsed>=15000&&elapsed<19000);assert.ok(Math.abs(angle-elapsed/1000*24*Math.PI/180)<1e-6);});
      save('rotation-timeline',{clock:'actual performance.now; real browser capture',start,end,samples:timeline});
      const video=videoPage.video();await videoContext.close();await video.saveAs(join(out,'rotation-15s.webm'));
      assert.ok(readFileSync(join(out,'rotation-15s.webm')).length>5000);console.log('PASS rotation video and timeline');
      await set({fixtureId:'helix-boundaries-v1',recordId:'circular10',focusBp:8,detailWindowBp:8});
      await page.evaluate(()=>window.__DNAWALL_TEST__.helix.run({rotation:false,travel:true}));
      const travel=[];for(let i=0;i<16;i++){travel.push(await page.evaluate(()=>({now:performance.now(),state:window.__DNAWALL_TEST__.captureState()})));await page.waitForTimeout(100);}
      await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('capture',true));
      check('travel-only-real-windows',()=>{assert.ok(new Set(travel.map(t=>t.state.state.focusBp)).size>2);assert.ok(travel.some((t,i)=>i&&t.state.state.focusBp<travel[i-1].state.state.focusBp));assert.ok(travel.every(t=>t.state.render.helix.cameraAngleRad===0));for(const t of travel)for(const b of t.state.render.helix.geometry.bases)assert.equal(b.reference,'AATTCAAAAG'[b.bp]);});save('travel-only-timeline',travel);
      await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('capture',false));
      const ends=[];
      for(const recordId of ['linear10','unknown10']){
        await set({fixtureId:'helix-boundaries-v1',recordId,focusBp:8,detailWindowBp:8});
        await page.evaluate(()=>window.__DNAWALL_TEST__.helix.run({rotation:false,travel:true}));
        await page.waitForFunction(()=>window.__DNAWALL_TEST__.captureState().state.focusBp===9&&!window.__DNAWALL_TEST__.helix.capture().motion.travel);
        ends.push(await page.evaluate(()=>window.__DNAWALL_TEST__.captureState()));
      }
      check('linear-unknown-stop',()=>assert.ok(ends.every(s=>s.state.focusBp===9&&!s.render.helix.motion.travel&&s.render.helix.geometry.bases.at(-1).bp===9)));save('travel-ends',ends);
      await set();await page.evaluate(()=>window.__DNAWALL_TEST__.helix.run({rotation:true,travel:false}));
      await page.waitForTimeout(500);await page.evaluate(()=>{window.__DNAWALL_TEST__.helix.pause('manual',true);window.__DNAWALL_TEST__.helix.pause('host',true);});
      const paused=await page.evaluate(()=>window.__DNAWALL_TEST__.helix.capture());await page.waitForTimeout(1000);await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('manual',false));await page.waitForTimeout(300);
      const stillPaused=await page.evaluate(()=>window.__DNAWALL_TEST__.helix.capture());check('pause-stops-raf',()=>{assert.equal(paused.frames.drawCount,stillPaused.frames.drawCount);assert.equal(paused.cameraAngleRad,stillPaused.cameraAngleRad);assert.equal(stillPaused.motion.rafScheduled,false);});
      await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('host',false));await page.waitForTimeout(300);const resumed=await page.evaluate(()=>window.__DNAWALL_TEST__.helix.capture());check('resume-no-catchup',()=>assert.ok(resumed.cameraAngleRad-paused.cameraAngleRad<.2));save('pause',{paused,stillPaused,resumed});
      await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('capture',true));
      const ordinary=await context.newPage();await ordinary.goto(`http://127.0.0.1:${port}/index.html`);await ordinary.waitForSelector('[data-control="console-open"]');
      await ordinary.locator('[data-control="console-open"]').click();
      await ordinary.locator('[data-motion="pause"]').click();
      const ui=await ordinary.evaluate(()=>({hasTestHook:!!window.__DNAWALL_TEST__,locale:document.documentElement.lang,paused:document.querySelector('[data-motion="pause"]').getAttribute('aria-pressed'),views:document.querySelectorAll('[data-helix-view]').length,bases:document.querySelectorAll('.base').length}));
      check('ordinary-controls-and-private-harness',()=>{assert.equal(ui.hasTestHook,false);assert.equal(ui.locale,'en');assert.equal(ui.paused,'true');assert.equal(ui.views,4);assert.equal(ui.bases,56);});
      await ordinary.screenshot({path:join(out,'ordinary-preview-paused.png')});save('ordinary-preview',ui);await ordinary.close();
      if(process.argv.includes('--performance')){
        await set();await page.evaluate(()=>{window.__DNAWALL_TEST__.helix.pause('capture',false);window.__DNAWALL_TEST__.helix.run({rotation:true,travel:false});});
        console.log('Performance: 30s warmup, then 60s actual clock sample.');
        await page.waitForTimeout(30000);await page.evaluate(()=>window.__DNAWALL_TEST__.helix.resetMetrics());
        const perfStart=await page.evaluate(()=>({now:performance.now(),memory:performance.memory?{usedJSHeapSize:performance.memory.usedJSHeapSize}:null}));
        await page.waitForTimeout(60000);
        await page.evaluate(()=>window.__DNAWALL_TEST__.helix.pause('capture',true));
        const perfEnd=await page.evaluate(()=>({now:performance.now(),helix:window.__DNAWALL_TEST__.helix.capture(),memory:performance.memory?{usedJSHeapSize:performance.memory.usedJSHeapSize}:null}));
        const performanceResult={clock:'actual performance.now',warmupSeconds:30,sampleSeconds:(perfEnd.now-perfStart.now)/1000,start:perfStart,end:perfEnd,thresholds:{averageFps:28.5,p95IntervalMs:50},meetsTarget:perfEnd.helix.frames.averageFps>=28.5&&perfEnd.helix.frames.p95IntervalMs<=50};
        save('performance',performanceResult);console.log('Performance: '+JSON.stringify(perfEnd.helix.frames));
      }
    }
    await page.evaluate(()=>window.__DNAWALL_TEST__.helix.dispose());const disposed=await page.evaluate(()=>window.__DNAWALL_TEST__.helix.capture());check('dispose-releases-resources',()=>{assert.equal(disposed.resources.live,0);assert.equal(disposed.views.length,0);assert.equal(disposed.motion.rafScheduled,false);});save('disposed',disposed);
    check('no-browser-exceptions',()=>assert.equal(errors.length,0,errors[0]??'no browser errors'));
  } catch(error) { results.push({id:'capture-run',status:'FAIL',error:error.stack??String(error)}); console.error(error);process.exitCode=1; }
  finally {
    save('index',{schemaVersion:1,runId,browser:browser.version(),host:'browser-preview',realWallpaperEngine:false,captures,results,errors,sourceHashes:Object.fromEntries(['assets/app.js','assets/science-worker.js','assets/core-job.js','apps/web/src/theme/theme.css'].map(file=>[file,createHash('sha256').update(readFileSync(join(webRoot,file))).digest('hex')]))});
    await context.close();await browser.close();await new Promise(r=>server.close(r));
    writeFileSync(join(repoRoot,'reports/task-06/latest-run.txt'),out+'\n');console.log('Task06 evidence: '+out);
  }
}
