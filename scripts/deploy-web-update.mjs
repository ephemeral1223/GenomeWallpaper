import assert from 'node:assert/strict';
import { cpSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, index, inside, sha } from './release-files.mjs';

const args = process.argv.slice(2), id = args[args.indexOf('--id') + 1];
if (!args.includes('--id') || !/^[a-z0-9-]{1,64}$/.test(id)) throw Error('Use --id update-id');
const root = inside(join(repo, 'dist/release', id), join(repo, 'dist/release'));
const json = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const manifest = json(join(root, 'web-update-manifest.json'));
assert.equal(manifest.candidate, id);
assert.equal(sha(join(root, 'source-index.json')), manifest.sourceIndexSha256);
for (const item of json(join(root, 'source-index.json')).sourceFiles) assert.equal(sha(inside(join(repo, item.path), repo)), item.sha256, item.path);
const previous = json(join(repo, 'dist/release', manifest.basedOn, 'web-update-manifest.json'));
// Preflight both roots before modifying either. Unknown/local edits are never
// erased. The previous frozen artifact is the hash-validated recovery copy.
const changes = ['preview', 'we'].map(host => {
  const source = inside(join(repo, manifest.artifacts[host].root), join(repo, 'dist/release'));
  const target = inside(join(repo, 'dist', host), join(repo, 'dist'));
  assert.deepEqual(index(source), manifest.artifacts[host].fileIndex, host + ' frozen artifact');
  assert.deepEqual(index(target), previous.artifacts[host].fileIndex, host + ' previous daily files');
  return { host, source, target };
});
for (const { host, source, target } of changes) {
  const nextPaths = new Set(manifest.artifacts[host].fileIndex.map(item => item.path));
  for (const item of manifest.artifacts[host].fileIndex) cpSync(inside(join(source, item.path), source), inside(join(target, item.path), target));
  for (const item of previous.artifacts[host].fileIndex) if (!nextPaths.has(item.path)) unlinkSync(inside(join(target, item.path), target));
  assert.deepEqual(index(target), manifest.artifacts[host].fileIndex, host + ' deployed files');
}
writeFileSync(join(root, 'deployment.json'), JSON.stringify({ candidate: id, deployedAtUtc: new Date().toISOString(), appBundleSha256: manifest.appBundleSha256, status: 'PASS_MEMBER_HASHES', previousFrozenUpdate: manifest.basedOn, targets: changes.map(({ host }) => 'dist/' + host), serverStopped: false }, null, 2) + '\n');
console.log('Daily preview and WE web assets match frozen update; existing preview server kept running.');
