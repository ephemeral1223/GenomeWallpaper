import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, inside, index, sha } from './release-files.mjs';

const args = process.argv.slice(2), id = args[args.indexOf('--id') + 1];
if (!args.includes('--id') || !/^[a-z0-9-]{1,64}$/.test(id)) throw Error('Use --id update-id --evidence reports/path');
const evidenceArg = args[args.indexOf('--evidence') + 1];
if (!args.includes('--evidence')) throw Error('Evidence root is required');
const evidence = inside(join(repo, evidenceArg), join(repo, 'reports'));
const root = inside(join(repo, 'dist/release', id), join(repo, 'dist/release'));
const json = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const result = { candidate: id, scope: 'Web performance update only; not a three-platform release verification', status: 'FAIL', g7: 'BLOCKED', checks: [] };
try {
  const manifest = json(join(root, 'web-update-manifest.json'));
  assert.equal(manifest.candidate, id);
  result.bundleSha256 = manifest.appBundleSha256;
  assert.equal(sha(join(root, 'source-index.json')), manifest.sourceIndexSha256);
  for (const item of json(join(root, 'source-index.json')).sourceFiles) assert.equal(sha(inside(join(repo, item.path), repo)), item.sha256, item.path);
  result.checks.push('source hashes');
  for (const host of ['preview', 'we']) {
    const artifact = manifest.artifacts[host], frozen = inside(join(repo, artifact.root), join(repo, 'dist/release'));
    assert.deepEqual(index(frozen), artifact.fileIndex);
    assert.deepEqual(index(join(repo, 'dist', host)), artifact.fileIndex);
    assert.ok(!readFileSync(join(frozen, 'index.html'), 'utf8').includes('data-capture'));
    for (const item of artifact.fileIndex) assert.ok(!/(?:^|\/)(?:node_modules|logs|user-data|\.local)(?:\/|$)|\.pdb$|\.map$|\.dnawall$|capture\.html$/.test(item.path), item.path);
    result.checks.push(host + ' frozen and daily member hashes / artifact exclusions');
  }
  for (const [name, records, bp, features] of [['20Mb', 1, 20_000_000, 0], ['64records', 64, 64_000, 0], ['200kfeatures', 1, 1000, 200_000]]) {
    const pressure = json(join(evidence, 'stress-final', name + '.json'));
    assert.equal(pressure.candidate, id); assert.equal(pressure.bundleSha, manifest.appBundleSha256);
    assert.equal(pressure.fields.records.length, records); assert.equal(pressure.fields.totalBp, bp); assert.equal(pressure.fields.featureCount, features);
    assert.equal(pressure.cachedQueryMs.length, 30);
    assert.equal(pressure.queryTrace.filter(message => message.direction === 'request' && message.operation === 'queryWindow').length, 30);
    assert.ok(pressure.queryP95Ms <= 100);
    result.checks.push(name + ' full data and 30 actual cached queries <=100ms p95');
  }
  const browser = json(join(evidence, 'browser/results.json'));
  assert.equal(browser.candidate, id); assert.equal(browser.bundleSha, manifest.appBundleSha256);
  assert.equal(browser.errors.length, 0); assert.equal(browser.external.length, 0); assert.ok(browser.checks.every(check => check.status === 'PASS'));
  result.checks.push('production entry / five sizes and two languages / offline');
  const feedback = json(join(evidence, 'feedback/results.json'));
  assert.equal(feedback.bundleSha, manifest.appBundleSha256);
  assert.equal(feedback.errors.length, 0); assert.ok(feedback.checks.length >= 20);
  for (const check of feedback.checks) assert.deepEqual(check.actual, check.expected, check.name);
  result.checks.push('20 accepted interaction regressions');
  const science = json(join(evidence, 'science/comparison.json'));
  assert.equal(science.candidate, id); assert.equal(science.bundleSha, manifest.appBundleSha256); assert.equal(science.browser.status, 'PASS');
  result.checks.push('browser scientific fields and unavailable-value boundaries');
  result.status = 'PASS_WEB_UPDATE_ONLY';
} catch (error) { result.error = String(error.message); process.exitCode = 1; }
writeFileSync(join(evidence, 'web-update-verification.json'), JSON.stringify(result, null, 2) + '\n');
console.log(result.status + '; G7 ' + result.g7);
