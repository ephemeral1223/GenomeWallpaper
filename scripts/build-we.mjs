/**
 * build:we — package the real HUD as a fully relative static page.
 *
 * The page is the same bundle the browser preview runs; only the paths are
 * made relative so Wallpaper Engine and the WebView2 virtual host can load it
 * from a folder without a development server.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { buildWeProject } from '../apps/web/src/settings/we-project.ts';
import { inside,newOutput } from './release-files.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultWeDir = join(repoRoot, 'dist', 'we');
const defaultWebRoot = process.env.DNAWALL_WEB_BUILD_ROOT ?? join(repoRoot, '.tools', 'web-js');

function plainTree(directory) {
  if (lstatSync(directory).isSymbolicLink()) throw new Error('Linked asset directory: ' + directory);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Linked asset: ' + entry.name);
    if (entry.isDirectory()) plainTree(join(directory, entry.name));
  }
}

function verifyAsset(weDir,rel) {
  const full = resolve(weDir, rel);
  const inside = relative(weDir, full);
  if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('Resource escapes dist/we: ' + rel);
  const info = lstatSync(full);
  if (!info.isFile() || !info.size || info.isSymbolicLink()) throw new Error('Missing/empty/link resource: ' + rel);
  return full;
}

export function packageWe(output=process.env.DNAWALL_WEB_PACKAGE_ROOT??defaultWeDir,webRoot=defaultWebRoot,host='we') {
  const weDir=resolve(output);
  const asset=rel=>verifyAsset(weDir,rel);
  inside(weDir,join(repoRoot,'dist'));
  if(weDir!==defaultWeDir)newOutput(weDir,join(repoRoot,'dist'));
  if (!existsSync(join(webRoot, 'index.html'))) throw new Error('WEB_BUILD_MISSING: run node scripts/build-web.mjs first.');
  if(weDir===defaultWeDir)rmSync(weDir, { recursive: true, force: true });
  mkdirSync(join(weDir, 'assets'), { recursive: true });
  for (const name of ['app.js', 'science-worker.js', 'core-job.js', 'LICENSE-three.txt', 'LICENSE-fflate.txt']) {
    cpSync(join(webRoot, 'assets', name), join(weDir, 'assets', name));
  }
  if (existsSync(join(webRoot, 'fonts'))) cpSync(join(webRoot, 'fonts'), join(weDir, 'fonts'), { recursive: true });
  cpSync(join(repoRoot, 'apps/web/public/preview.png'), join(weDir, 'preview.png'));
  if(host==='we')writeFileSync(join(weDir, 'project.json'), JSON.stringify(buildWeProject(), null, 2) + '\n');
  const css = readFileSync(join(webRoot, 'apps', 'web', 'src', 'theme', 'theme.css'), 'utf8')
    .replaceAll("url('/fonts/", "url('./fonts/");
  if (css.includes("url('/")) throw new Error('theme.css still contains a root-absolute URL');
  writeFileSync(join(weDir, 'theme.css'), css);
  const html = [
    '<!doctype html>',
    `<html lang="en" data-host="${host}">`,
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '    <title>GenomeWallpaper — Interactive DNA Wallpaper</title>',
    '    <link rel="stylesheet" href="./theme.css" />',
    '  </head>',
    '  <body>',
    '    <div id="app" class="dna-wallpaper"></div>',
    '    <script defer src="./assets/app.js"></script>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');
  writeFileSync(join(weDir, 'index.html'), html);
  plainTree(weDir);
  const required = ['index.html', ...(host==='we'?['project.json']:[]), 'preview.png', 'theme.css', 'assets/app.js', 'assets/science-worker.js', 'assets/core-job.js', 'fonts/Rajdhani-Medium.woff2'];
  required.forEach(asset);
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const url = match[1];
    if (url.startsWith('#') || /^(?:[a-z]+:|\/\/|\/)/i.test(url)) throw new Error('HTML resource must be relative: ' + url);
    asset(decodeURIComponent(url.split(/[?#]/)[0]));
  }
  const cssUrls = css.matchAll(/url\('([^']+)'\)/g);
  for (const match of cssUrls) {
    const url = match[1];
    if (/^(?:[a-z]+:|\/\/|\/)/i.test(url)) throw new Error('CSS resource must be relative: ' + url);
    asset(url);
  }
  for (const rel of required.filter((name) => name.endsWith('.js'))) {
    try { new Script(readFileSync(asset(rel), 'utf8'), { filename: rel }); }
    catch (error) { throw new Error('Syntax check failed: ' + rel + ': ' + (error instanceof Error ? error.message : String(error))); }
  }
  const bytes = readdirSync(weDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + lstatSync(join(entry.parentPath ?? entry.path, entry.name)).size, 0);
  console.log('[build:'+host+'] Packaged ' + (bytes / 1024 / 1024).toFixed(2) + ' MiB of relative HUD assets. Actual host execution is NOT_TESTED by this command.');
  return weDir;
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])try {
  packageWe();
} catch (error) {
  console.error('[build:we] ' + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
