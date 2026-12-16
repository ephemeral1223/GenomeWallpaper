import { spawn } from 'node:child_process';
import { mkdir, rm, copyFile, writeFile, readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const core = await import(pathToFileURL(path.join(root, '.tools/core-js/src/index.js')).href);
const pkgPath = path.join(root, 'tests/fixtures/packages/pbr322.dnawall');
const smokeRoot = path.join(root, '.tools/smoke');
const hostExe = path.join(root, 'apps/windows/GenomeWallpaper.Host/bin/Release/net10.0-windows/win-x64/GenomeWallpaper.Host.exe');

const pass = [];
const fail = [];
function check(name, ok, detail) {
  if (ok) pass.push(name);
  else { fail.push(name); console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
}

/** 写出 <dataDir>/dataset/current.json 与包文件；返回包的解码结果。 */
async function prepareDataDir(dataDir, packageBytes) {
  const decoded = await core.decodeDatasetPackage(packageBytes);
  if (decoded.status !== 'success') throw new Error('PACKAGE_DECODE_FAILED ' + decoded.code + ' ' + decoded.message);
  const dataset = decoded.package.manifest.dataset;
  const revision = dataset.datasetRevision;
  await rm(dataDir, { recursive: true, force: true });
  await mkdir(path.join(dataDir, 'dataset/packages'), { recursive: true });
  await writeFile(path.join(dataDir, 'dataset/packages', revision + '.dnawall'), packageBytes);
  await writeFile(path.join(dataDir, 'dataset/current.json'), JSON.stringify({
    schemaVersion: 1, datasetId: dataset.datasetId, datasetRevision: revision, packageFile: 'packages/' + revision + '.dnawall',
  }));
  return decoded.package;
}

async function startHost(dataDir) {
  const port = await freePort();
  const child = spawn(hostExe, ['--bridge-only', '--data-dir', dataDir, '--port', String(port), '--exit-after', '120'], { stdio: 'inherit' });
  let token = '';
  for (let i = 0; i < 150 && !token; i++) {
    try {
      const pairing = JSON.parse(await readFile(path.join(dataDir, 'bridge.json'), 'utf8'));
      if (pairing.token && pairing.port === port) token = pairing.token;
    } catch { /* 尚未写出 */ }
    if (!token) await new Promise((r) => setTimeout(r, 100));
  }
  if (!token) { child.kill(); throw new Error('PAIRING_NOT_WRITTEN'); }
  const base = 'http://127.0.0.1:' + port + '/v1/' + token + '/';
  return { child, token, base };
}

async function stopHost(host) {
  if (!host || host.child.exitCode !== null) return;
  const exited = new Promise((r) => host.child.once('exit', r));
  host.child.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
}

function makeClient(base) {
  return async function get(pathAndQuery, init) {
    const res = await fetch(base + pathAndQuery, init);
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null;
    const type = res.headers.get('content-type') || '';
    if (type.includes('json')) { try { json = JSON.parse(buf.toString('utf8')); } catch { json = null; } }
    return { status: res.status, headers: res.headers, buf, json };
  };
}
const codeOf = (r) => (r.json && r.json.error ? r.json.error.code : '');

async function waitReady(get) {
  for (let i = 0; i < 150; i++) {
    try { const r = await get('state'); if (r.status === 200) return r.json; } catch { /* 未就绪 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

async function phaseDemo() {
  const dataDir = path.join(smokeRoot, 'demo');
  const decoded = await prepareDataDir(dataDir, new Uint8Array(await readFile(pkgPath)));
  const dataset = decoded.manifest.dataset;
  const revision = dataset.datasetRevision;
  const recordId = dataset.records[0].id;
  const record = decoded.records[0];
  const sequence = Buffer.from(record.sequence).toString('ascii');
  console.log('[demo] revision=' + revision + ' recordId=' + recordId + ' lengthBp=' + record.summary.lengthBp + ' features=' + record.features.length);
  const host = await startHost(dataDir);
  try {
    const get = makeClient(host.base);
    const state = await waitReady(get);
    check('state.ready', state?.status === 'ready', JSON.stringify(state));
    check('state.revision', state?.datasetRevision === revision, String(state?.datasetRevision));
    check('state.navigation.default', state?.navigation?.recordId === recordId && state?.navigation?.focusBp === 0, JSON.stringify(state?.navigation));

    const manifest = await get('manifest');
    check('manifest.200', manifest.status === 200, String(manifest.status));
    check('manifest.header', manifest.headers.get('x-dnawall-dataset-revision') === revision);
    check('manifest.datasetId', manifest.json?.datasetId === dataset.datasetId, String(manifest.json?.datasetId));
    check('manifest.records', Array.isArray(manifest.json?.records) && manifest.json.records[0]?.id === recordId);

    check('manifest.query.400', (await get('manifest?unexpected=1')).status === 400);
    check('manifest.post.405', (await get('manifest', { method: 'POST' })).status === 405);
    check('badToken.401', (await fetch(host.base.replace(host.token, 'f'.repeat(64)) + 'state')).status === 401);
    check('unknownEndpoint.404', (await get('does-not-exist')).status === 404);

    const q = (start, end) => 'sequence?datasetRevision=' + encodeURIComponent(revision) + '&recordId=' + recordId + '&start=' + start + '&end=' + end;
    const seq = await get(q(0, 12));
    check('sequence.200', seq.status === 200, String(seq.status) + ' ' + codeOf(seq));
    check('sequence.body', seq.buf.toString('ascii') === sequence.slice(0, 12), seq.buf.toString('ascii'));
    check('sequence.headers', seq.headers.get('x-dnawall-record-id') === recordId && seq.headers.get('x-dnawall-start') === '0' && seq.headers.get('x-dnawall-end') === '12');
    const tail = await get(q(sequence.length - 8, sequence.length));
    check('sequence.tail', tail.buf.toString('ascii') === sequence.slice(sequence.length - 8), tail.buf.toString('ascii'));
    const empty = await get(q(sequence.length, sequence.length));
    check('sequence.empty.200', empty.status === 200 && empty.buf.length === 0, String(empty.status) + ':' + empty.buf.length);
    const past = await get(q(0, sequence.length + 1));
    check('sequence.outOfRange.400', past.status === 400 && codeOf(past) === 'BAD_REQUEST', String(past.status) + ':' + codeOf(past));
    check('sequence.staleRevision.409', (await get('sequence?datasetRevision=stale&recordId=' + recordId + '&start=0&end=12')).status === 409);
    check('sequence.unknownRecord.404', (await get('sequence?datasetRevision=' + encodeURIComponent(revision) + '&recordId=nope&start=0&end=12')).status === 404);

    const featQ = 'features?datasetRevision=' + encodeURIComponent(revision) + '&recordId=' + recordId + '&start=0&end=' + sequence.length;
    const feat = await get(featQ + '&limit=3');
    check('features.200', feat.status === 200, String(feat.status) + ' ' + codeOf(feat));
    check('features.total', feat.json?.total === record.features.length, String(feat.json?.total) + '/' + record.features.length);
    check('features.limit', Array.isArray(feat.json?.items) && feat.json.items.length === 3, String(feat.json?.items?.length));
    check('features.itemShape', Boolean(feat.json?.items?.[0]?.parts?.length && feat.json.items[0].id && feat.json.items[0].recordId === recordId));
    const featOffset = await get(featQ + '&offset=1&limit=2');
    check('features.offset', featOffset.json?.items?.[0]?.id === feat.json?.items?.[1]?.id, String(featOffset.json?.items?.[0]?.id));
    check('features.limitTooBig.400', (await get(featQ + '&limit=1001')).status === 400);
    check('features.windowTooBig.400', (await get('features?datasetRevision=' + encodeURIComponent(revision) + '&recordId=' + recordId + '&start=0&end=' + (sequence.length + 1))).status === 400);

    const tileQ = (level, index) => 'tiles?datasetRevision=' + encodeURIComponent(revision) + '&recordId=' + recordId + '&level=' + level + '&tileIndex=' + index;
    const tile = await get(tileQ(0, 0));
    check('tiles.200', tile.status === 200, String(tile.status) + ' ' + codeOf(tile));
    check('tiles.shape', tile.json?.level === 0 && tile.json?.tileIndex === 0 && Array.isArray(tile.json?.bins) && tile.json.bins.length > 0 && tile.json.bins.length <= 256, String(tile.json?.bins?.length));
    check('tiles.revision', tile.json?.datasetRevision === revision);
    for (const level of [1, 2, 3]) {
      const upper = await get(tileQ(level, 0));
      check('tiles.level' + level, upper.status === 200 && upper.json?.level === level && upper.json?.binSizeBp === 256 * Math.pow(4, level), String(upper.status) + ':L' + upper.json?.level + ':bin' + upper.json?.binSizeBp);
    }
    check('tiles.missing.404', (await get(tileQ(99, 0))).status === 404);

    const preflight = await fetch(host.base + 'manifest', {
      method: 'OPTIONS',
      headers: { Origin: 'https://genome-wallpaper.invalid', 'Access-Control-Request-Method': 'GET' },
    });
    check('preflight.204', preflight.status === 204, String(preflight.status));
    check('preflight.origin', preflight.headers.get('access-control-allow-origin') === 'https://genome-wallpaper.invalid');
    check('cors.evil.403', (await get('manifest', { headers: { Origin: 'https://evil.invalid' } })).status === 403);

  } finally { await stopHost(host); }

  // 无效包必须被拒绝且不影响已提交数据集：把指针指向一个截断的包，重启宿主后应报 503 而不是崩溃。
  const pointerPath = path.join(dataDir, 'dataset/current.json');
  const goodPointer = await readFile(pointerPath, 'utf8');
  await writeFile(path.join(dataDir, 'dataset/packages/broken.dnawall'), Buffer.from('not a zip'));
  await writeFile(pointerPath, JSON.stringify({ schemaVersion: 1, datasetId: 'x', datasetRevision: 'broken', packageFile: 'packages/broken.dnawall' }));
  const broken = await startHost(dataDir);
  try {
    const brokenGet = makeClient(broken.base);
    const brokenState = await waitReady(brokenGet);
    check('brokenPackage.noDataset', brokenState?.status === 'noDataset', JSON.stringify(brokenState?.status));
    check('brokenPackage.manifest503', (await brokenGet('manifest')).status === 503);
    check('brokenPackage.sequence503', (await brokenGet('sequence?datasetRevision=broken&recordId=x&start=0&end=1')).status === 503);
  } finally {
    await stopHost(broken);
    await writeFile(pointerPath, goodPointer);
  }
}

async function phaseLong() {
  const dataDir = path.join(smokeRoot, 'long');
  const sequence = 'ACGT'.repeat(17500); // 70,000bp
  const imported = core.importFile(new TextEncoder().encode('>LONGREC synthetic smoke fixture\n' + sequence + '\n'), 'long.fasta', 'smoke-long');
  if (imported.status !== 'success') { check('long.import', false, JSON.stringify(imported.diagnostics?.slice(0, 2))); return; }
  const encoded = await core.encodeDatasetPackage(imported.dataset);
  const decoded = await prepareDataDir(dataDir, encoded.bytes);
  const revision = decoded.manifest.dataset.datasetRevision;
  const recordId = decoded.manifest.dataset.records[0].id;
  console.log('[long] revision=' + revision + ' recordId=' + recordId + ' lengthBp=' + decoded.manifest.dataset.records[0].lengthBp);
  const host = await startHost(dataDir);
  try {
    const get = makeClient(host.base);
    const state = await waitReady(get);
    check('long.state.ready', state?.status === 'ready' && state?.datasetRevision === revision, JSON.stringify(state?.status));
    const q = (start, end) => 'sequence?datasetRevision=' + encodeURIComponent(revision) + '&recordId=' + recordId + '&start=' + start + '&end=' + end;
    const full = await get(q(0, 65536));
    check('long.window65536.200', full.status === 200 && full.buf.length === 65536, String(full.status) + ':' + full.buf.length);
    const tooLarge = await get(q(0, 65537));
    check('long.window65537.413', tooLarge.status === 413 && codeOf(tooLarge) === 'WINDOW_TOO_LARGE', String(tooLarge.status) + ':' + codeOf(tooLarge));
    const mid = await get(q(65530, 65540));
    check('long.mid.200', mid.status === 200 && mid.buf.toString('ascii') === sequence.slice(65530, 65540), mid.buf.toString('ascii'));
  } finally { await stopHost(host); }
}

try {
  await phaseDemo();
  await phaseLong();
} catch (error) {
  fail.push('EXCEPTION ' + (error && error.message));
  console.log('EXCEPTION ' + (error && error.stack));
}
console.log('\nPASS ' + pass.length + '  FAIL ' + fail.length);
if (fail.length) for (const f of fail) console.log('  - ' + f);
process.exit(fail.length ? 1 : 0);
