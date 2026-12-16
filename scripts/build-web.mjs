/**
 * Static build of the web HUD (task 05 capture path).
 *
 * `vite build` is the official bundler, but this sandbox cannot spawn Vite's
 * worker (spawn EPERM inside optimizeSafeRealPathSync). This script emits the
 * same TypeScript with tsc into .tools/web-js and writes a runnable
 * index.html, so the capture pipeline exercises the real modules instead of a
 * hand-written mock. Vite remains the documented dev/build path.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { bundleBrowser } from './bundle-browser.mjs';
import { newOutput } from './release-files.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_JS_ROOT = join(repoRoot, '.tools', 'web-js');
const outDir = process.env.DNAWALL_WEB_BUILD_ROOT ? newOutput(process.env.DNAWALL_WEB_BUILD_ROOT,join(repoRoot,'.tools','release-builds')) : WEB_JS_ROOT;

export function buildWeb() {
  if(!process.env.DNAWALL_WEB_BUILD_ROOT)rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const tsc = join(repoRoot, 'node_modules', 'typescript', 'lib', 'tsc.js');
  const res = spawnSync(
    process.execPath,
    [
      tsc,
      '-p', join(repoRoot, 'apps', 'web', 'tsconfig.json'),
      '--noEmit', 'false',
      '--allowImportingTsExtensions', 'false',
      '--outDir', outDir,
      '--rootDir', repoRoot,
      '--declaration', 'false',
      '--declarationMap', 'false',
      '--sourceMap', 'false',
    ],
    // stdio must be inherited: capturing a child's piped output is denied in
    // the DSH file sandbox (spawn EPERM on pipe creation).
    { cwd: repoRoot, stdio: 'inherit' },
  );
  if (res.status !== 0) {
    throw new Error('tsc emit failed (status ' + res.status + (res.error ? ', ' + res.error.message : '') + ')');
  }

  const html = readFileSync(join(repoRoot, 'apps', 'web', 'index.html'), 'utf8')
    .replace('/src/theme/theme.css', '/apps/web/src/theme/theme.css')
    .replace('type="module" src="/src/main.ts"', 'defer src="./assets/app.js"');
  mkdirSync(join(outDir, 'assets'), { recursive: true });
  for (const [name, entry] of [
    ['app.js', 'apps/web/src/main.ts'],
    ['science-worker.js', 'apps/web/src/worker/worker-entry.ts'],
    ['core-job.js', 'apps/web/src/worker/core-job-entry.ts'],
  ]) writeFileSync(join(outDir, 'assets', name), bundleBrowser(join(repoRoot, entry), repoRoot));
  writeFileSync(join(outDir, 'index.html'), html);
  // Capture-only page: opts the test hook in via data-capture, so the shipped
  // index.html never exposes window.__DNAWALL_TEST__ (task 05 T05-08).
  writeFileSync(
    join(outDir, 'capture.html'),
    html.replace('<html', '<html data-capture="true"'),
  );
  cpSync(join(repoRoot, 'apps', 'web', 'public'), outDir, { recursive: true });
  const fixtureOut = join(outDir, 'fixtures');
  mkdirSync(fixtureOut, { recursive: true });
  cpSync(join(repoRoot, 'tests', 'fixtures', 'visual', 'helix-boundaries.gb'), join(fixtureOut, 'helix-boundaries.gb'));
  cpSync(join(repoRoot, 'node_modules', 'three', 'LICENSE'), join(outDir, 'assets', 'LICENSE-three.txt'));
  cpSync(join(repoRoot, 'node_modules', 'fflate', 'LICENSE'), join(outDir, 'assets', 'LICENSE-fflate.txt'));

  // tsc only emits JavaScript; the stylesheet is referenced by the page and was
  // previously missing from the output tree, so the captured page had no theme.
  const themeSrc = join(repoRoot, 'apps', 'web', 'src', 'theme');
  const themeOut = join(outDir, 'apps', 'web', 'src', 'theme');
  mkdirSync(themeOut, { recursive: true });
  for (const name of readdirSync(themeSrc)) {
    if (name.endsWith('.css')) cpSync(join(themeSrc, name), join(themeOut, name));
  }

  // The page graph must not ship test modules (they import node: builtins).
  for (const dir of [join(outDir, 'apps', 'web', 'test'), join(outDir, 'apps', 'web', 'src')]) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue;
      const full = join(entry.parentPath ?? entry.path, entry.name);
      if (/\.test\.js$/.test(entry.name)) rmSync(full, { force: true });
    }
  }
  rmSync(join(outDir, 'apps', 'web', 'test'), { recursive: true, force: true });

  // Fail the build instead of shipping a page whose assets 404.
  const required = [
    'index.html',
    'capture.html',
    'apps/web/src/main.js',
    'assets/app.js',
    'assets/science-worker.js',
    'assets/core-job.js',
    'apps/web/src/theme/theme.css',
    'fonts/IBMPlexMono-Regular.woff2',
  ];
  const missing = required.filter((rel) => !existsSync(join(outDir, rel)));
  if (missing.length > 0) throw new Error('build output is missing: ' + missing.join(', '));
  return outDir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = buildWeb();
  console.log('[build:web] emitted ' + dir);
}
