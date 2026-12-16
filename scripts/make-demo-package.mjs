import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const sourcePath = path.join(root, 'tests/fixtures/demo/pbr322-j01749.1.gb');
const outPath = path.join(root, 'tests/fixtures/packages/pbr322.dnawall');
const emitDir = path.join(root, '.tools/core-js');

// core 使用 TS 参数属性，Node 的 strip-only 模式无法直接加载，先让 tsc 产出 ESM。
const tsc = spawnSync(process.execPath, [
  path.join(root, 'node_modules/typescript/lib/tsc.js'),
  '-p', path.join(root, 'packages/core/tsconfig.json'),
  '--noEmit', 'false',
  '--outDir', emitDir,
  '--declaration', 'false', '--declarationMap', 'false', '--sourceMap', 'false',
], { stdio: 'inherit' });
if (tsc.status !== 0) {
  console.error('TSC_EMIT_FAILED exit=' + tsc.status);
  process.exit(1);
}

const core = await import(pathToFileURL(path.join(emitDir, 'src/index.js')).href);
const bytes = new Uint8Array(await readFile(sourcePath));
const result = core.importFile(bytes, 'pbr322-j01749.1.gb', 'demo-pbr322');
if (result.status !== 'success') {
  console.error('IMPORT_FAILED status=' + result.status);
  for (const d of result.diagnostics.slice(0, 20)) console.error(d.severity + ' ' + d.code + ' ' + d.message);
  process.exit(1);
}
const dataset = result.dataset;
const encoded = await core.encodeDatasetPackage(dataset);
await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, encoded.bytes);
const sha = createHash('sha256').update(encoded.bytes).digest('hex');
console.log('records=' + dataset.records.map((r) => r.summary.id + ':' + r.summary.lengthBp + 'bp:' + r.features.length + 'f').join(','));
console.log('diagnostics=' + dataset.diagnostics.length);
console.log('entries=' + encoded.manifest.entries.length);
console.log('capabilities=' + JSON.stringify(encoded.manifest.dataset.capabilities));
console.log('packageBytes=' + encoded.bytes.length);
console.log('packageSha256=' + sha);
console.log('recordIds=' + encoded.manifest.dataset.records.map((r) => r.id).join(','));
console.log('sourceSha256=' + createHash('sha256').update(bytes).digest('hex'));
