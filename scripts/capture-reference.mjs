/**
 * `pnpm capture:reference` — task 05 unified capture entry.
 *
 * Serves the static build in `.tools/web-js` over loopback HTTP and drives the
 * installed Edge in headless mode, so the PNGs come from the same HTML/CSS/JS
 * that `build:we` packages. The matrix is the five contract viewports in both
 * locales plus the task-05 representative cases (1280×1024, uiScale 0.75 and
 * 1.5 in Chinese, and a record with no annotation), all with the frozen
 * reference scenario (fixture, record, focus 99, front camera, seed 1701,
 * animation time 0, DPR 1).
 *
 * The JSON beside each PNG is NOT written here: the captured page measures its
 * own DOM (layout rectangles, panel fill, clipped text, font results) and POSTs
 * that state to this server, so a PNG can never be paired with a fabricated
 * state. A run fails when the browser did not submit, when the PNG is missing,
 * truncated or a different pixel size than requested, or when the page reports
 * clipped text or document overflow.
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { computeLayout } from '../apps/web/src/layout/layout.ts';
import { autoDetailWindowBp } from '../apps/web/src/layout/detail-window.ts';
import { CAPTURE_VIEWPORTS } from '../apps/web/src/harness/scenario.ts';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(join(here, '..'));
const WEB_ROOT = join(REPO, '.tools', 'web-js');
const CAPTURE_ROOT = join(REPO, 'reports', 'task-05', 'evidence', 'captures');
const LOCALES = ['en', 'zh'];
const MIN_PNG_BYTES = 5000;
const DESIGN_ASPECT = 16 / 9;
// Smoke knobs: DNAWALL_CAPTURE_LIMIT=1 keeps a single shot, DNAWALL_CAPTURE_TIMEOUT_MS
// bounds each browser launch so a stuck headless instance cannot block the run.
const CAPTURE_LIMIT = Number(process.env.DNAWALL_CAPTURE_LIMIT ?? '0') || 0;
const SPAWN_TIMEOUT_MS = Number(process.env.DNAWALL_CAPTURE_TIMEOUT_MS ?? '120000') || 120000;
const RUN_ID = (process.env.DNAWALL_CAPTURE_RUN ?? timestamp()).replace(/[^0-9A-Za-z-]/g, '');
const OUT_DIR = join(CAPTURE_ROOT, `run-${RUN_ID}`);

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function findEdge() {
  const candidates = [
    process.env.DNAWALL_EDGE,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * Static file server plus the `POST /__capture` sink the page reports to.
 * The browser request is served by the same event loop, so the browser is
 * spawned asynchronously — a blocking spawn would deadlock this server.
 */
function serveWebRoot(submissions, outputDirectory = OUT_DIR, webRoot = WEB_ROOT) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/__capture') {
      const stem = url.searchParams.get('stem') ?? '';
      const failed = url.searchParams.get('failed') === '1';
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        let body = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = null;
        }
        if (!/^[A-Za-z0-9._-]+$/.test(stem) || stem.length === 0) {
          res.writeHead(400, { 'content-type': 'text/plain' });
          res.end('bad stem');
          return;
        }
        if (failed) {
          submissions.set(stem, { error: body && typeof body.error === 'string' ? body.error : 'page reported a capture failure' });
        } else if (!body) {
          submissions.set(stem, { error: 'page submitted unreadable JSON' });
        } else {
          writeFileSync(join(outputDirectory, `${stem}.json`), JSON.stringify(body, null, 2) + '\n');
          submissions.set(stem, { state: body });
        }
        res.writeHead(204);
        res.end();
      });
      return;
    }

    const requested = decodeURIComponent(url.pathname);
    const relative = requested === '/' ? 'index.html' : requested.replace(/^\/+/, '');
    const file = normalize(join(webRoot, relative));
    if (!file.startsWith(webRoot) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolveListen({ server, port: typeof address === 'object' && address ? address.port : 0 });
    });
  });
}

/** Launch Edge without blocking the event loop; resolves when the process exits. */
function runBrowser(bin, url, pngPath, width, height) {
  const profile = join(
    tmpdir(),
    `dnawall-capture-${process.pid}-${width}x${height}-${Math.random().toString(36).slice(2, 8)}`,
  );
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--disable-breakpad',
    '--no-first-run',
    '--disable-extensions',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--virtual-time-budget=15000',
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    `--screenshot=${pngPath}`,
    url,
  ];
  return new Promise((resolveRun) => {
    let child;
    try {
      // stdio 'ignore': this sandbox denies piped child stdio (EPERM on pipes).
      child = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
    } catch (error) {
      resolveRun({ status: null, signal: null, error: String(error && error.message ? error.message : error) });
      return;
    }
    let timer = setTimeout(() => {
      timer = null;
      try {
        child.kill();
      } catch {
        // already gone
      }
    }, SPAWN_TIMEOUT_MS);
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      resolveRun({ status: null, signal: null, error: error.message });
    });
    child.on('exit', (code, signal) => {
      if (timer) clearTimeout(timer);
      rmSync(profile, { recursive: true, force: true });
      resolveRun({ status: code, signal, error: null });
    });
  });
}

/** PNG header check: real pixel size, not just a non-empty file. */
function readPng(file) {
  if (!existsSync(file)) return null;
  const buffer = readFileSync(file);
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return { bytes: buffer.length, width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/**
 * Capture matrix: the five contract viewports in both locales, plus the task-05
 * representative cases (low resolution, both uiScale extremes, a record with no
 * annotation). `dataset` names the data source the page must report back.
 */
function captureCases() {
  const cases = [];
  for (const viewport of CAPTURE_VIEWPORTS) {
    for (const locale of LOCALES) {
      cases.push({
        stem: `v1-${viewport.width}x${viewport.height}-${locale}-front-0ms`,
        width: viewport.width,
        height: viewport.height,
        locale,
        uiScale: 1,
        dataset: 'demo-pbr322',
      });
    }
  }
  cases.push({
    stem: 'v1-1280x1024-en-low-front-0ms',
    width: 1280,
    height: 1024,
    locale: 'en',
    uiScale: 1,
    dataset: 'demo-pbr322',
  });
  for (const uiScale of [0.75, 1.5]) {
    cases.push({
      stem: `v1-1920x1080-zh-ui${String(Math.round(uiScale * 100)).padStart(3, '0')}-front-0ms`,
      width: 1920,
      height: 1080,
      locale: 'zh',
      uiScale,
      dataset: 'demo-pbr322',
    });
  }
  cases.push({
    stem: 'v1-1920x1080-en-unannotated-front-0ms',
    width: 1920,
    height: 1080,
    locale: 'en',
    uiScale: 1,
    dataset: 'fixture-unannotated-400',
  });
  cases.push({ stem: 'v1-1920x1080-en-dense-long-names-front-0ms', width: 1920, height: 1080, locale: 'en', uiScale: 1, dataset: 'fixture-dense' });
  return cases;
}

async function main() {
  if (!existsSync(join(WEB_ROOT, 'index.html')) || !existsSync(join(WEB_ROOT, 'apps/web/src/theme/theme.css'))) {
    console.error('capture:reference: static build missing or incomplete — run `node scripts/build-web.mjs` first.');
    process.exitCode = 3;
    return;
  }
  const edge = findEdge();
  if (!edge) {
    console.error('capture:reference: no Edge binary found (set DNAWALL_EDGE); PNG gate BLOCKED.');
    process.exitCode = 2;
    return;
  }
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  /** stem -> browser-submitted state or page-reported failure */
  const submissions = new Map();
  const { server, port } = await serveWebRoot(submissions);
  const captures = [];
  try {
    for (const captureCase of captureCases()) {
      const { stem, width, height, locale } = captureCase;
      const viewport = { width, height };
      const layout = computeLayout(viewport);
      const ratio = width / height;
      // 16:9 and narrower pin the reference 56; wider viewports use the contract's
      // auto value (3440×1440 → 75, 5120×1440 → 112).
      const pinned = ratio <= DESIGN_ASPECT + 1e-9 ? 56 : null;
      const expectedDetail = pinned ?? autoDetailWindowBp(width, height);
      {
        const pngPath = join(OUT_DIR, `${stem}.png`);
        const params = new URLSearchParams({ lang: locale, capture: stem });
        if (pinned !== null) params.set('detail', String(pinned));
        if (captureCase.uiScale !== 1) params.set('uiscale', String(captureCase.uiScale));
        if (captureCase.dataset !== 'demo-pbr322') params.set('dataset', captureCase.dataset === 'fixture-dense' ? 'dense' : 'unannotated');
        const url = `http://127.0.0.1:${port}/capture.html?${params}`;
        const run = await runBrowser(edge, url, pngPath, width, height);
        await sleep(600); // let an in-flight submission finish before judging it

        const problems = [];
        if (run.error) problems.push(`browser: ${run.error}`);
        else if (run.status !== 0) problems.push(`browser exit ${run.status}${run.signal ? ' / ' + run.signal : ''}`);

        const png = readPng(pngPath);
        if (!png) problems.push('no readable PNG');
        else {
          if (png.bytes < MIN_PNG_BYTES) problems.push(`PNG only ${png.bytes} bytes`);
          if (png.width !== viewport.width || png.height !== viewport.height) {
            problems.push(`PNG ${png.width}x${png.height} != ${viewport.width}x${viewport.height}`);
          }
        }

        const submission = submissions.get(stem);
        const state = submission?.state ?? null;
        if (!submission) problems.push('page submitted no capture state');
        else if (submission.error) problems.push(`page error: ${submission.error}`);
        else if (!state) problems.push('page submitted no state payload');
        else {
          if (state.schemaVersion !== 1) problems.push(`state schemaVersion ${state.schemaVersion}`);
          if (state.stem !== stem) problems.push('state stem does not match capture');
          if (!state.meta?.stateReady) problems.push('state reports not ready');
          if (!state.meta?.fontsReady || state.fonts?.families?.some(f => !f.loaded)) problems.push('fonts were not ready');
          if (state.dom?.fontFloor?.violations?.length) problems.push('Chinese font floor violated');
          if (state.meta?.viewport?.width !== viewport.width || state.meta?.viewport?.height !== viewport.height) {
            problems.push(`state viewport ${state.meta?.viewport?.width}x${state.meta?.viewport?.height}`);
          }
          if (state.render?.detailWindowBp !== expectedDetail) {
            problems.push(`detailWindowBp ${state.render?.detailWindowBp} != ${expectedDetail}`);
          }
          if (state.dom?.baseCount !== expectedDetail) {
            problems.push(`rungs ${state.dom?.baseCount} != ${expectedDetail}`);
          }
          if (state.render?.uiScale !== captureCase.uiScale) {
            problems.push(`uiScale ${state.render?.uiScale} != ${captureCase.uiScale}`);
          }
          if (state.render?.datasetKey !== captureCase.dataset) {
            problems.push(`datasetKey ${state.render?.datasetKey} != ${captureCase.dataset}`);
          }
          if (state.dom?.document?.overflowX || state.dom?.document?.overflowY) {
            problems.push('document overflows the viewport');
          }
          if (Array.isArray(state.dom?.clippedText) && state.dom.clippedText.length > 0) {
            problems.push(`clipped text: ${state.dom.clippedText.slice(0, 3).join(' | ')}`);
          }
        }

        const ok = problems.length === 0;
        captures.push({
          stem,
          locale,
          width,
          height,
          uiScale: captureCase.uiScale,
          dataset: captureCase.dataset,
          wide: layout.wide,
          detailWindowBp: expectedDetail,
          png,
          pngFile: png ? `reports/task-05/evidence/captures/run-${RUN_ID}/${stem}.png` : null,
          stateFile: state ? `reports/task-05/evidence/captures/run-${RUN_ID}/${stem}.json` : null,
          browserExit: run.status,
          overflowingRegions: state?.dom?.overflowing ?? null,
          ellipsisCount: state?.dom?.ellipsisCount ?? null,
          problems,
          status: ok ? 'PASS' : 'FAIL',
        });
        console.log(`${ok ? 'PASS' : 'FAIL'} ${stem} png=${png ? png.width + 'x' + png.height + ' ' + png.bytes + 'B' : 'none'} exit=${run.status}${ok ? '' : ' :: ' + problems.join('; ')}`);
        if (CAPTURE_LIMIT > 0 && captures.length >= CAPTURE_LIMIT) break;
      }
    }
  } finally {
    server.close();
  }

  const summary = {
    total: captures.length,
    pass: captures.filter((c) => c.status === 'PASS').length,
    fail: captures.filter((c) => c.status === 'FAIL').length,
  };
  const index = {
    schemaVersion: 2,
    runId: RUN_ID,
    // Each capture's JSON is authored by the captured page, not by this script.
    note: 'PNG and JSON come from one browser run; the state JSON is submitted by the page.',
    viewports: CAPTURE_VIEWPORTS,
    cases: captureCases(),
    captures,
    summary,
  };
  writeFileSync(join(OUT_DIR, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  const runs = readdirSync(CAPTURE_ROOT)
    .filter((name) => name.startsWith('run-'))
    .sort();
  writeFileSync(
    join(CAPTURE_ROOT, 'index.json'),
    JSON.stringify({ schemaVersion: 2, latestRun: RUN_ID, runs, summary }, null, 2) + '\n',
  );
  console.log(`capture:reference ${summary.pass}/${summary.total} PASS -> ${OUT_DIR}`);
  if (summary.fail > 0) process.exitCode = 2;
}

if (process.argv.includes('--review-edges')) {
  const { captureReviewEdges } = await import('./capture-review-edges.mjs');
  await captureReviewEdges({ serve: serveWebRoot, repoRoot: REPO });
} else if (process.argv.includes('--hosts')) {
  const { captureHosts } = await import('./capture-hosts.mjs');
  await captureHosts({ serve: serveWebRoot, repoRoot: REPO });
} else if (process.argv.includes('--integration')) {
  const { captureIntegration } = await import('./capture-integration.mjs');
  await captureIntegration({ serve: serveWebRoot, repoRoot: REPO });
} else if (process.argv.includes('--task06')) {
  const { captureHelix } = await import('./capture-helix.mjs');
  await captureHelix({ serve: serveWebRoot, readPng, webRoot: WEB_ROOT, repoRoot: REPO });
} else await main();
