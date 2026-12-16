import { writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Build a G0-compatible dataset package (docs/tasks/00, "隔离 G0 兼容数据集").
 *
 * The committed dataset is a real .dnawall package produced by the same encoder
 * the application uses; nothing here injects data into the host. The records and
 * sequences are exactly G0Fixture's: probe 23 bp and render56 56 bp, linear,
 * topologySource=userOverride, annotationStatus=notProvided, no features.
 *
 * Usage: node scripts/make-compat-dataset.mjs [dataDir]
 *   dataDir defaults to <repo>/.tools/g0-data
 */

const root = path.resolve(import.meta.dirname, '..');
const dataDir = path.resolve(root, process.argv[2] ?? '.tools/g0-data');
const emitDir = path.join(root, '.tools/core-js');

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

const DATASET_ID = 'compat-fixture';
const DATASET_REVISION = 'probe-v1';
const PROBE = 'ACGTRYSWKMBDHVNACGTACGT';
const RENDER56 = 'ACGTTGCA'.repeat(7);

function record(id, sequence) {
  return {
    summary: {
      id,
      name: id,
      accession: null,
      lengthBp: sequence.length,
      molecule: 'DNA',
      topology: 'linear',
      topologySource: 'userOverride',
      strandedness: 'unknown',
      annotationStatus: 'notProvided',
      sourceFileIds: [],
    },
    sequence: new TextEncoder().encode(sequence),
    features: [],
    rawMetadata: {},
  };
}

const records = [record('probe', PROBE), record('render56', RENDER56)];
const dataset = {
  manifest: {
    schemaVersion: 1,
    datasetId: DATASET_ID,
    datasetRevision: DATASET_REVISION,
    createdAtUtc: '1970-01-01T00:00:00.0000000Z',
    title: 'G0 compatibility fixture (probe 23 bp, render56 56 bp)',
    sourceFiles: [],
    records: records.map((r) => r.summary),
    importerVersion: 'compat-fixture',
    algorithmVersions: {},
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: false, statisticsTiles: false, navigationState: true },
  },
  records,
  diagnostics: [],
};

const encoded = await core.encodeDatasetPackage(dataset, { tilesFor: () => [], navigationState: true });
const packagesDir = path.join(dataDir, 'dataset', 'packages');
await mkdir(packagesDir, { recursive: true });
const packagePath = path.join(packagesDir, DATASET_REVISION + '.dnawall');
await writeFile(packagePath, encoded.bytes);
await writeFile(path.join(dataDir, 'dataset', 'current.json'), JSON.stringify({
  schemaVersion: 1,
  datasetId: encoded.manifest.dataset.datasetId,
  datasetRevision: encoded.manifest.dataset.datasetRevision,
  packageFile: 'packages/' + DATASET_REVISION + '.dnawall',
}, null, 2) + '\n');

console.log('dataDir=' + dataDir);
console.log('package=' + packagePath + ' bytes=' + encoded.bytes.length);
console.log('datasetId=' + encoded.manifest.dataset.datasetId + ' revision=' + encoded.manifest.dataset.datasetRevision);
console.log('records=' + encoded.manifest.dataset.records.map((r) => r.id + ':' + r.lengthBp + 'bp').join(','));
console.log('capabilities=' + JSON.stringify(encoded.manifest.dataset.capabilities));
console.log('entries=' + encoded.manifest.entries.length);
