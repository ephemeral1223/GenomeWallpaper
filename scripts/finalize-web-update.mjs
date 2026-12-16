import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, index, sha, inside } from './release-files.mjs';

const args = process.argv.slice(2);
const id = args[args.indexOf('--id') + 1], basedOn = args[args.indexOf('--based-on') + 1];
if (!args.includes('--id') || !args.includes('--based-on') || ![id, basedOn].every(value => /^[a-z0-9-]{1,64}$/.test(value))) throw Error('Use --id update-id --based-on previous-update-id');
const root = inside(join(repo, 'dist/release', id), join(repo, 'dist/release'));
if (existsSync(join(root, 'web-update-manifest.json'))) throw Error('UPDATE_ALREADY_FINALIZED');
const put = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const artifacts = {};
const appSha = sha(join(root, 'preview/assets/app.js'));
for (const host of ['preview', 'we']) {
  const directory = join(root, host);
  assert.equal(sha(join(directory, 'assets/app.js')), appSha);
  for (const [from, to] of [['USER-GUIDE.zh-CN.md', 'README.zh-CN.md'], ['THIRD-PARTY-NOTICES.md', 'THIRD-PARTY-NOTICES.md'], ['PROJECT-RIGHTS.txt', 'PROJECT-RIGHTS.txt']]) cpSync(join(repo, 'docs/release', from), join(directory, to));
  mkdirSync(join(directory, 'samples'), { recursive: true });
  for (const name of ['pbr322-j01749.1.gb', 'provenance.json']) cpSync(join(repo, 'tests/fixtures/demo', name), join(directory, 'samples', name));
  put(join(directory, 'candidate.json'), { purpose: 'local-review-web-update', candidate: id, basedOn, host, status: 'G7_NOT_RELEASED', appBundleSha256: appSha });
  artifacts[host] = { root: `dist/release/${id}/${host}`, fileIndex: index(directory) };
}
const sourceFiles = ['apps/web/src', 'apps/web/test', 'apps/web/public', 'packages/core/src', 'scripts'].flatMap(path => index(join(repo, path)).map(item => ({ ...item, path: path + '/' + item.path })));
put(join(root, 'source-index.json'), { candidate: id, git: 'not available', sourceFiles });
put(join(root, 'web-update-manifest.json'), {
  schemaVersion: 1, candidate: id, basedOn, scope: 'web-performance-update-only', generatedAtUtc: new Date().toISOString(),
  status: 'G7_NOT_RELEASED', appBundleSha256: appSha, sourceIndexSha256: sha(join(root, 'source-index.json')), artifacts,
  limitations: ['No rebuilt portable package or new three-host release', 'Bundled Runtime launch failure unresolved', 'Actual WE/desktop/multiple displays/clean machine not tested'],
});
console.log('Finalized web update ' + id + '; full release gate remains separate.');
