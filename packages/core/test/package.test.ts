import { describe, expect, test } from 'vitest';
import {
  PACKAGE_LIMITS,
  PackageError,
  decodeDatasetPackage,
  encodeDatasetPackage,
  normaliseEntryPath,
  readZip,
  writeZip,
} from '../src/index.ts';
import type { DatasetManifest, Feature, ParsedDataset, ParsedRecord } from '../src/index.ts';

function record(id: string, sequence: string, features: Feature[] = []): ParsedRecord {
  return {
    summary: {
      id,
      name: id.toUpperCase(),
      accession: null,
      lengthBp: sequence.length,
      molecule: 'DNA',
      topology: 'circular',
      topologySource: 'imported',
      strandedness: 'double',
      annotationStatus: features.length > 0 ? 'provided' : 'notProvided',
      sourceFileIds: ['src-1'],
    },
    sequence: Uint8Array.from(sequence, (ch) => ch.charCodeAt(0)),
    features,
    rawMetadata: { description: ['synthetic test record'] },
  };
}

test('host fixture explicitly declares live navigation and omits unavailable tiles', async () => {
  const records = [record('probe', 'ACGTRYSWKMBDHVNACGTACGT')];
  const dataset = { manifest: manifestFor(records), records, diagnostics: [] };
  const ordinary = await encodeDatasetPackage(dataset);
  expect(ordinary.manifest.dataset.capabilities.navigationState).toBe(false);
  const host = await encodeDatasetPackage(dataset, { tilesFor: () => [], navigationState: true });
  expect(host.manifest.dataset.capabilities).toEqual({ sequence: true, features: false, statisticsTiles: false, navigationState: true });
  const decoded = await decodeDatasetPackage(host.bytes);
  expect(decoded.status).toBe('success');
});

function feature(recordId: string, id: string): Feature {
  return {
    id,
    recordId,
    type: 'CDS',
    label: id,
    parentIds: [],
    location: {
      kind: 'range',
      start: 1,
      end: 4,
      startFuzz: 'exact',
      endFuzz: 'exact',
    },
    rawLocation: '2..4',
    parts: [
      { start: 1, end: 4, sourcePartId: null, strand: '+', phase: 0, partialStart: false, partialEnd: false },
    ],
    sourceParts: [],
    biologicalPartOrder: [0],
    strand: '+',
    qualifiers: { product: ['test product'] },
    evidence: 'imported',
    sourceFileIds: ['src-1'],
    extractionStatus: 'exact',
    diagnosticCodes: [],
  };
}

function manifestFor(records: ParsedRecord[]): DatasetManifest {
  return {
    schemaVersion: 1,
    datasetId: 'dataset-test',
    datasetRevision: 'rev-test-0001',
    createdAtUtc: '2026-11-01T00:00:00.000Z',
    title: 'Test dataset',
    sourceFiles: [{ id: 'src-1', displayName: 'test.gb', format: 'genbank', byteLength: 100, sha256: 'a'.repeat(64) }],
    records: records.map((r) => r.summary),
    importerVersion: 'test-importer/1',
    algorithmVersions: { statistics: '1' },
    diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: true, statisticsTiles: true, navigationState: false },
  };
}

function dataset(records: ParsedRecord[]): ParsedDataset {
  return { manifest: manifestFor(records), records, diagnostics: [] };
}

async function filesOf(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const files = await readZip(bytes, {
    maxTotalUncompressedBytes: PACKAGE_LIMITS.maxTotalUncompressedBytes,
    maxEntryUncompressedBytes: PACKAGE_LIMITS.maxEntryUncompressedBytes,
    maxEntries: PACKAGE_LIMITS.maxEntries,
  });
  return new Map(files.map((file) => [file.path, file.data]));
}

function repack(files: Map<string, Uint8Array>): Uint8Array {
  return writeZip([...files.entries()].map(([path, data]) => ({ path, data })));
}

function patchFirstCentralEntryAttrs(bytes: Uint8Array, externalAttributes: number): Uint8Array {
  const copy = bytes.slice();
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  let eocd = -1;
  for (let i = 22; i <= Math.min(copy.length, 22 + 0xffff); i++) {
    const offset = copy.length - i;
    if (offset >= 0 && view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const centralOffset = view.getUint32(eocd + 16, true);
  view.setUint32(centralOffset + 38, externalAttributes, true);
  return copy;
}

describe('dnawall package round trip', () => {
  test('encodes and decodes records, features, metadata and tiles', async () => {
    const source = dataset([
      record('rec-a', 'ACGTACGTAAGG', [feature('rec-a', 'feat-1')]),
      record('rec-b', 'TTTT'),
    ]);
    const encoded = await encodeDatasetPackage(source, { importerVersion: 'test-importer/2' });
    const decoded = await decodeDatasetPackage(encoded.bytes);
    expect(decoded.status).toBe('success');
    if (decoded.status !== 'success') return;
    expect(decoded.package.manifest.packageFormat).toBe('dnawall');
    expect(decoded.package.manifest.dataset.importerVersion).toBe('test-importer/2');
    expect(decoded.package.records.map((r) => r.summary.id)).toEqual(['rec-a', 'rec-b']);
    const first = decoded.package.records[0]!;
    expect(String.fromCharCode(...first.sequence)).toBe('ACGTACGTAAGG');
    expect(first.features.map((f) => f.id)).toEqual(['feat-1']);
    expect(first.metadata['description']).toEqual(['synthetic test record']);
    expect(first.tiles.length).toBeGreaterThan(0);
    expect(first.tiles[0]!.recordId).toBe('rec-a');
    expect(decoded.package.packageSha256).toBe(encoded.sha256);
    expect(decoded.package.manifest.dataset.capabilities.statisticsTiles).toBe(true);
  });

  test('is byte-deterministic for the same dataset', async () => {
    const source = dataset([record('rec-a', 'ACGT')]);
    const first = await encodeDatasetPackage(source);
    const second = await encodeDatasetPackage(source);
    expect(first.sha256).toBe(second.sha256);
    expect(first.bytes.length).toBe(second.bytes.length);
  });

  test('registers every entry in the manifest and nothing else', async () => {
    const source = dataset([record('rec-a', 'ACGT')]);
    const encoded = await encodeDatasetPackage(source);
    const files = await filesOf(encoded.bytes);
    const registered = new Set(encoded.manifest.entries.map((entry) => entry.path));
    for (const path of files.keys()) {
      if (path === 'manifest.json') continue;
      expect(registered.has(path)).toBe(true);
    }
    expect(files.has('records/rec-a/sequence.bin')).toBe(true);
    expect(files.has('indices/rec-a/tiles.json')).toBe(true);
    expect(files.has('diagnostics.json')).toBe(true);
  });

  test('encodes a large reference without overflowing the argument limit', async () => {
    const lengthBp = 200_000;
    const sequence = 'ACGT'.repeat(lengthBp / 4);
    const encoded = await encodeDatasetPackage(dataset([record('rec-big', sequence)]));
    const decoded = await decodeDatasetPackage(encoded.bytes);
    expect(decoded.status).toBe('success');
    if (decoded.status !== 'success') return;
    const stored = decoded.package.records[0]!;
    expect(stored.sequence.byteLength).toBe(lengthBp);
    expect(stored.tiles.length).toBeGreaterThan(0);
    const level0 = stored.tiles.filter((tile) => tile.level === 0);
    const totalLengthBp = level0.reduce(
      (sum, tile) => sum + tile.bins.reduce((binSum, bin) => binSum + bin.counts.lengthBp, 0),
      0,
    );
    expect(totalLengthBp).toBe(lengthBp);
  });

  test('rejects a tampered payload byte', async () => {
    const encoded = await encodeDatasetPackage(dataset([record('rec-a', 'ACGT')]));
    const files = await filesOf(encoded.bytes);
    const sequence = files.get('records/rec-a/sequence.bin')!;
    sequence[0] = 0x43; // AACGT -> CACGT
    const decoded = await decodeDatasetPackage(repack(files));
    expect(decoded.status).toBe('error');
    if (decoded.status === 'error') expect(decoded.code).toBe('PACKAGE_ENTRY_HASH_MISMATCH');
  });

  test('rejects an entry the manifest does not register', async () => {
    const encoded = await encodeDatasetPackage(dataset([record('rec-a', 'ACGT')]));
    const files = await filesOf(encoded.bytes);
    files.set('records/rec-a/extra.bin', new Uint8Array([1, 2, 3]));
    const decoded = await decodeDatasetPackage(repack(files));
    expect(decoded.status).toBe('error');
    if (decoded.status === 'error') expect(decoded.code).toBe('PACKAGE_ENTRY_UNREGISTERED');
  });

  test('rejects a manifest whose hash no longer matches', async () => {
    const encoded = await encodeDatasetPackage(dataset([record('rec-a', 'ACGT', [feature('rec-a', 'f1')])]));
    const files = await filesOf(encoded.bytes);
    const manifest = JSON.parse(new TextDecoder().decode(files.get('manifest.json')!)) as {
      entries: Array<{ path: string; sha256: string }>;
    };
    const featuresEntry = manifest.entries.find((entry) => entry.path.endsWith('features.json'))!;
    featuresEntry.sha256 = 'f'.repeat(64);
    files.set('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
    const decoded = await decodeDatasetPackage(repack(files));
    expect(decoded.status).toBe('error');
    if (decoded.status === 'error') expect(decoded.code).toBe('PACKAGE_ENTRY_HASH_MISMATCH');
  });

  test('rejects a symlink entry via the unix mode bits', async () => {
    const encoded = await encodeDatasetPackage(dataset([record('rec-a', 'ACGT')]));
    const decoded = await decodeDatasetPackage(patchFirstCentralEntryAttrs(encoded.bytes, 0xa1ff0000));
    expect(decoded.status).toBe('error');
    if (decoded.status === 'error') expect(decoded.code).toBe('PACKAGE_SYMLINK_ENTRY');
  });

  test('rejects a record that claims a sequence but ships none', async () => {
    const encoded = await encodeDatasetPackage(dataset([record('rec-a', 'ACGT')]));
    const files = await filesOf(encoded.bytes);
    files.delete('records/rec-a/sequence.bin');
    const manifest = JSON.parse(new TextDecoder().decode(files.get('manifest.json')!)) as {
      entries: Array<{ path: string }>;
    };
    manifest.entries = manifest.entries.filter((entry) => !entry.path.endsWith('sequence.bin'));
    files.set('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
    const decoded = await decodeDatasetPackage(repack(files));
    expect(decoded.status).toBe('error');
    if (decoded.status === 'error') expect(decoded.code).toBe('PACKAGE_RECORD_MISMATCH');
  });

  test('rejects truncated and non-ZIP input', async () => {
    const encoded = await encodeDatasetPackage(dataset([record('rec-a', 'ACGT')]));
    const truncated = await decodeDatasetPackage(encoded.bytes.slice(0, encoded.bytes.length - 10));
    expect(truncated.status).toBe('error');
    const garbage = await decodeDatasetPackage(new Uint8Array([1, 2, 3, 4, 5]));
    expect(garbage.status).toBe('error');
    if (garbage.status === 'error') expect(garbage.code).toBe('PACKAGE_NOT_ZIP');
  });

  test('refuses unsafe entry names when writing', () => {
    expect(() => normaliseEntryPath('/etc/passwd')).toThrowError(PackageError);
    expect(() => normaliseEntryPath('C:/Windows/system32')).toThrowError(PackageError);
    expect(() => normaliseEntryPath('records\\rec\\sequence.bin')).toThrowError(PackageError);
    expect(() => normaliseEntryPath('../escape.bin')).toThrowError(PackageError);
    expect(() => normaliseEntryPath('records//sequence.bin')).toThrowError(PackageError);
    expect(() => normaliseEntryPath('./manifest.json')).toThrowError(PackageError);
    expect(normaliseEntryPath('records/rec-a/sequence.bin')).toBe('records/rec-a/sequence.bin');
  });

  test('refuses duplicate entry names when writing', () => {
    const data = new Uint8Array([1]);
    expect(() =>
      writeZip([
        { path: 'a.bin', data },
        { path: 'a.bin', data },
      ]),
    ).toThrowError(PackageError);
  });
});
