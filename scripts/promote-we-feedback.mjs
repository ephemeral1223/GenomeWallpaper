/** Promote verified web bytes; retain the former daily build before replacing it. */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, inside, index, sha } from './release-files.mjs';
const id = 'desktop-20261104-04';
const stage = inside(join(repo, 'dist/candidates', id + '-final2'), join(repo, 'dist'));
const evidence = JSON.parse(readFileSync(join(repo, 'reports/we-feedback-2026-11-04/evidence/browser/results.json'), 'utf8'));
assert.equal(evidence.status, 'PASS');
const backup = inside(join(repo, 'dist/revisions/we-feedback-20261104-01'), join(repo, 'dist'));
assert.ok(!existsSync(backup), 'Daily backup already exists; inspect before re-running');
assert.equal(sha(join(repo, 'dist/portable', id, 'web/assets/app.js')), evidence.bundleSha);
for (const host of ['we', 'preview']) {
  const source = join(stage, host);
  assert.equal(sha(join(source, 'assets/app.js')), evidence.bundleSha);
  assert.ok(!readFileSync(join(source, 'index.html'), 'utf8').includes('data-capture'));
  index(source); // Reject symlinks and unstable files before mutation.
}
mkdirSync(backup, { recursive: true });
for (const host of ['we', 'preview']) {
  const target = inside(join(repo, 'dist', host), join(repo, 'dist'));
  if (existsSync(target)) {
    cpSync(target, join(backup, host), { recursive: true, errorOnExist: true });
    assert.deepEqual(index(target), index(join(backup, host)));
  }
  rmSync(target, { recursive: true, force: true });
  cpSync(join(stage, host), target, { recursive: true });
  assert.deepEqual(index(target), index(join(stage, host)));
  writeFileSync(join(target, 'candidate.json'), JSON.stringify({ candidate: id, status: 'G7_NOT_RELEASED', appBundleSha256: evidence.bundleSha }) + '\n');
}
console.log('Verified daily web builds promoted; previous bytes retained at ' + backup);
