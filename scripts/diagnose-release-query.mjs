import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, previewRoot, bundleSha } from './release-browser-lib.mjs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { repo } from './release-files.mjs';
const out = join(repo, 'reports/task-09-repair-2026-11-04/diagnosis'); mkdirSync(out, { recursive: true });
const trace = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__profile') { const item = { at: Date.now(), text: url.searchParams.get('stage') }; trace.push(item); console.log(item.text); return res.writeHead(200).end(); }
  if (url.pathname === '/__qa/capture.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(previewRoot, 'index.html'), 'utf8').replace('<html', '<html data-capture="true"').replace('<head>', '<head><base href="/preview/">'));
  const file = resolve(previewRoot, '.' + url.pathname.replace(/^\/preview/, ''));
  if (!file.startsWith(previewRoot + sep)) return res.writeHead(404).end();
  try { let content = readFileSync(file); if (file.endsWith('core-job.js')) content = instrument(content.toString()); if (file.endsWith('science-worker.js')) content = instrumentCoordinator(content.toString()); res.writeHead(200, { 'content-type': { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' }[extname(file)] ?? 'application/octet-stream' }).end(content); }
  catch (e) { res.writeHead(404).end(String(e)); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage();
page.on('console', msg => { if (msg.text().startsWith('PROFILE')) { trace.push({ at: Date.now(), text: msg.text() }); console.log(msg.text()); } });
page.on('pageerror', e => trace.push({ error: String(e) }));
function instrument(code) {
  for (const fragment of [
    'const reference = asText(record.sequence);',
    'const composition = (0, index_ts_1.compositionStatistics)(reference, topology);',
    'const annotation = (0, index_ts_1.summarizeAnnotations)(record.features, summary.annotationStatus);',
    'const restrictions = (0, index_ts_1.scanCatalog)(index_ts_1.ENZYME_CATALOG, reference, {',
    'globalBins: binSeries(reference, 0, lengthBp, lengthBp, topology, 24, record.features),',
  ]) {
    if (!code.includes(fragment)) throw Error('PROFILE_ANCHOR_MISSING ' + fragment);
    code = code.replace(fragment, `console.info('PROFILE '+performance.now()+' BEFORE ${fragment.split(' = ')[0].split(':')[0]}');\n` + fragment);
  }
  // Object properties need an expression; move this marker into binSeries.
  code = code.replace(/console.info\('PROFILE '\+performance.now\(\)\+' BEFORE globalBins'\);\n/, '');
  code = code.replace('function binSeries(reference, start, lengthBp, recordLengthBp, topology, binCount, features) {', "function binSeries(reference, start, lengthBp, recordLengthBp, topology, binCount, features) { console.info('PROFILE '+performance.now()+' BIN '+lengthBp+' FEATURES '+features.length);");
  code = code.replace('return bins;', "console.info('PROFILE '+performance.now()+' BIN DONE'); return bins;");
  code = code.replace('scope.postMessage({ ok: true, value }', "console.info('PROFILE '+performance.now()+' POST '+e.data.kind); scope.postMessage({ ok: true, value }");
  code = code.replaceAll("console.info('PROFILE '+performance.now()+", "profile(");
  return "function profile(stage){ void fetch('/__profile?stage='+encodeURIComponent(stage)); }\n" + code;
}
function instrumentCoordinator(code) {
  for (const [anchor, marker] of [
    ['entry.hits = result.hits;', 'GLOBAL RECEIVED'],
    ['const snapshot = {', 'SNAPSHOT BEGIN'],
    ['contextComposition:', 'CONTEXT COMPOSITION'],
    ['contextFeatures: this.featurePage', 'FEATURE PAGE'],
    ['statisticsTiles: this.tiles.get', 'SNAPSHOT TILES'],
    ['return Object.assign(snapshot,', 'HUD SNAPSHOT'],
    ['scope.postMessage(reply,', 'REPLY POST'],
  ]) {
    if (!code.includes(anchor)) throw Error('PROFILE_ANCHOR_MISSING ' + anchor);
    if (anchor.endsWith(':') || anchor.includes(': this.')) continue;
    code = code.replace(anchor, `profile('${marker}');\n` + anchor);
  }
  for (const name of ['windowStatistics', 'featurePage', 'restrictionPage', 'translations', 'overlappingFeatures']) {
    code = code.replace(new RegExp('(    '+name+'\\([^\\n]+\\) \\{)'), `$1 profile('${name}');`);
  }
  return "function profile(stage){ void fetch('/__profile?stage='+encodeURIComponent(stage)); }\n" + code;
}
let deadline;
try {
  await page.addInitScript(() => {
    window.__diagnosisMessages = [];
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args) { super(...args); this.addEventListener('message', e => { const d=e.data; window.__diagnosisMessages.push({at:performance.now(),direction:'reply',id:d.requestId,status:d.status,error:d.error,stage:d.payload?.stage}); }); }
      postMessage(m, ...rest) { window.__diagnosisMessages.push({at:performance.now(),direction:'request',id:m.requestId,operation:m.operation,kind:m.payload?.kind}); return super.postMessage(m, ...rest); }
    };
  });
  await page.goto(origin + '/__qa/capture.html'); await page.waitForFunction(() => window.__DNAWALL_TEST__?.helix.capture()?.ready);
  console.log('START 20Mb instrumented child worker');
  await Promise.race([
    page.evaluate(async () => { await window.__DNAWALL_TEST__.setSources([{ sourceFileId: 'synthetic', displayName: 'SYNTHETIC-20Mb.fa', bytes: '>SYNTHETIC_20Mb\n' + 'ACGT'.repeat(5_000_000) }]); }),
    new Promise((_, reject) => { deadline = setTimeout(() => reject(Error('DIAGNOSIS_DEADLINE_45S')), 45000); }),
  ]);
  console.log('COMPLETED');
} catch (e) { trace.push({ error: String(e) }); console.log(String(e)); process.exitCode = 1; }
finally { clearTimeout(deadline); const messages = await Promise.race([page.evaluate(() => window.__diagnosisMessages), new Promise(r => setTimeout(() => r('MAIN_THREAD_UNRESPONSIVE'), 2000))]); writeFileSync(join(out, '20Mb-instrumented-parent.json'), JSON.stringify({ bundleSha, instrumented: true, trace, messages }, null, 2)); await browser.close(); server.close(); }
