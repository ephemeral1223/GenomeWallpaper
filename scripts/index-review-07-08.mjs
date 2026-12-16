import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const report = join(root, 'reports/review-07-08-2026-11-03');
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const record = path => ({ path: relative(root, path).replaceAll('\\', '/'), bytes: statSync(path).size, sha256: sha256(path) });
function files(directory, exclude = new Set()) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink() || exclude.has(entry.name)) return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path, exclude) : [path];
  });
}
const weRoot = join(root, 'dist/we');
const portableRoot = join(root, 'dist/portable/011');
const project = JSON.parse(readFileSync(join(weRoot, 'project.json'), 'utf8'));
assert.equal(project.type, 'web');
for (const name of [project.file, project.preview]) assert.ok(existsSync(join(weRoot, name)));
assert.equal(Object.keys(project.general.properties).length, 17);
assert.equal(project.general.properties.datasource.value, 'demo');
assert.equal(project.general.properties.bridgeurl.value, '');
assert.ok(!readFileSync(join(weRoot, 'index.html'), 'utf8').includes('data-capture'));
const weFiles = files(weRoot);
for (const path of weFiles) {
  assert.ok(!/(?:capture\.html|\.test\.|pairing\.json|settings\.json|current\.json|\.dnawall$)/i.test(path), path);
  if (!['.js', '.css', '.json', '.html'].includes(extname(path))) continue;
  const text = readFileSync(path, 'utf8');
  assert.ok(!/E:[\\/](?:deepseek)|C:[\\/]Users[\\/]Administrator/i.test(text), path);
  assert.ok(!/http:\/\/127\.0\.0\.1:\d+\/v1\/[0-9a-f]{64}\//.test(text), path);
}
const packagedFiles = weFiles.map(path => {
  const name = relative(weRoot, path);
  assert.equal(sha256(path), sha256(join(portableRoot, 'web', name)), 'portable web differs: ' + name);
  return record(path);
});
const manifestPath = join(portableRoot, 'package-manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
assert.equal(manifest.runId, '011'); assert.equal(manifest.runtimeBundled, true);
writeFileSync(join(report, 'evidence/package-verification.json'), JSON.stringify({
  passed: true, candidate: 'dist/portable/011', weFileCount: weFiles.length,
  weBytes: packagedFiles.reduce((sum, file) => sum + file.bytes, 0),
  propertyCount: 17, credentialsInProject: false, previewTestEntry: false,
  portableWebIdentical: true, packageManifest: record(manifestPath), weFiles: packagedFiles,
  runtimeVersion: manifest.fixedRuntimeVersion, sdkVersion: manifest.sdkVersion,
  webView2SdkVersion: manifest.webView2SdkVersion,
  limitations: 'Static scan and build manifest are not clean-machine, WE, or desktop acceptance.',
}, null, 2) + '\n');
const sourceRoots = ['apps/web/src', 'apps/web/test', 'apps/windows/GenomeWallpaper.Host', 'apps/windows/GenomeWallpaper.Host.Tests', 'tests/native-fact-runner', 'scripts', 'preview'];
const extensions = new Set(['.ts', '.cs', '.csproj', '.mjs', '.ps1', '.cmd']);
const sources = sourceRoots.flatMap(name => files(join(root, name), new Set(['bin', 'obj', 'runs', 'node_modules'])))
  .filter(path => extensions.has(extname(path)));
sources.push(...['package.json', 'native-dependencies.json', 'apps/web/public/preview.png'].map(name => join(root, name)));
writeFileSync(join(report, 'source-index.json'), JSON.stringify({ note: 'Current scoped source snapshot; no Git diff is available. This includes unchanged dependencies within these source folders.', files: sources.sort().map(record) }, null, 2) + '\n');
const evidence = files(join(report, 'evidence')).sort().map(record);
writeFileSync(join(report, 'evidence-index.json'), JSON.stringify({ note: 'Final evidence is identified in README; intermediate failed/superseded runs are retained for provenance.', files: evidence }, null, 2) + '\n');
console.log(`PASS package011 / ${weFiles.length} WE files / 17 properties / ${sources.length} source hashes / ${evidence.length} evidence hashes`);
