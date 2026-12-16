import { expect, test } from 'vitest';
import type { DatasetManifest, PackageManifest, ParsedDataset, ParsedRecord } from '../../../packages/core/src/index.ts';
import { sha256Hex } from '../../../packages/core/src/index.ts';
import { importDatasetToHost, importNativeDataset, type NativeImportHost } from '../src/host/native-import.ts';
import { Application } from '../src/client/application.ts';
import { InMemoryStore } from '../src/store/in-memory.ts';
import { InProcessWorker } from './in-process-worker.ts';
import { base64Decode, NativeHostError, type BeginImportReply, type CommitImportReply, type WriteImportReply } from '../src/host/native-host.ts';

function record(id: string, sequence: string): ParsedRecord {
  return {
    summary: {
      id, name: id.toUpperCase(), accession: null, lengthBp: sequence.length, molecule: 'DNA', topology: 'circular',
      topologySource: 'imported', strandedness: 'double', annotationStatus: 'notProvided', sourceFileIds: ['src-1'],
    },
    sequence: Uint8Array.from(sequence, ch => ch.charCodeAt(0)),
    features: [],
    rawMetadata: {},
  };
}

function dataset(records: ParsedRecord[]): ParsedDataset {
  const manifest: DatasetManifest = {
    schemaVersion: 1, datasetId: 'dataset-native-test', datasetRevision: 'rev-native-test-1',
    createdAtUtc: '2026-11-02T00:00:00.000Z', title: 'Native import test',
    sourceFiles: [{ id: 'src-1', displayName: 'test.gb', format: 'genbank', byteLength: 100, sha256: 'a'.repeat(64) }],
    records: records.map(item => item.summary), importerVersion: 'test-importer/1',
    algorithmVersions: { statistics: '1' }, diagnosticSummary: { info: 0, warning: 0, error: 0 },
    capabilities: { sequence: true, features: true, statisticsTiles: true, navigationState: false },
  };
  return { manifest, records, diagnostics: [] };
}

class FakeHost implements NativeImportHost {
  manifest: PackageManifest | null = null;
  readonly chunks = new Map<string, Uint8Array[]>();
  readonly offsets = new Map<string, number>();
  readonly cancelled: string[] = [];
  failWrite = false;
  skipEntries = false;
  private session = 'imp-test-1';
  async beginImport(manifest: PackageManifest): Promise<BeginImportReply> {
    this.manifest = manifest;
    const entries = this.skipEntries ? [] : manifest.entries.map((entry, index) => ({ entryId: 'entry-' + index, path: entry.path }));
    return { importSessionId: this.session, entries };
  }
  async writeImportChunk(importSessionId: string, entryId: string, offset: number, bytesBase64: string): Promise<WriteImportReply> {
    expect(importSessionId).toBe(this.session);
    if (this.failWrite) throw new NativeHostError('CHUNK_OFFSET_MISMATCH', 'host rejected the chunk');
    expect(offset).toBe(this.offsets.get(entryId) ?? 0);
    const chunk = base64Decode(bytesBase64);
    const list = this.chunks.get(entryId) ?? [];
    list.push(chunk);
    this.chunks.set(entryId, list);
    this.offsets.set(entryId, offset + chunk.byteLength);
    return { acceptedBytes: chunk.byteLength, nextOffset: offset + chunk.byteLength };
  }
  async commitImport(importSessionId: string): Promise<CommitImportReply> {
    expect(importSessionId).toBe(this.session);
    return { status: 'committed', datasetId: 'dataset-native-test', datasetRevision: 'rev-native-test-1' };
  }
  async cancelImport(importSessionId: string): Promise<unknown> {
    this.cancelled.push(importSessionId);
    return { status: 'cancelled' };
  }
  bytes(entryId: string): Uint8Array {
    const list = this.chunks.get(entryId) ?? [];
    const total = list.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of list) { joined.set(chunk, offset); offset += chunk.byteLength; }
    return joined;
  }
}

test('the encoded package entries reach the host with their exact bytes and hashes', async () => {
  const host = new FakeHost();
  const source = 'ACGT'.repeat(40_000);
  const committed = await importDatasetToHost(host, dataset([record('rec-native', source)]));
  expect(committed.status).toBe('committed');
  expect(host.manifest).not.toBeNull();
  const entries = host.manifest!.entries;
  expect(entries.length).toBeGreaterThan(1);
  const byPath = new Map(host.manifest!.entries.map((entry, index) => [entry.path, 'entry-' + index]));
  for (const entry of entries) {
    const entryId = byPath.get(entry.path)!;
    const bytes = host.bytes(entryId);
    expect(bytes.byteLength, entry.path).toBe(entry.byteLength);
    expect(await sha256Hex(bytes), entry.path).toBe(entry.sha256);
  }
  expect(host.cancelled).toEqual([]);
});

test('a rejected write cancels the open import and keeps the original error', async () => {
  const host = new FakeHost();
  host.failWrite = true;
  await expect(importDatasetToHost(host, dataset([record('rec-fail', 'ACGT'.repeat(1000))])))
    .rejects.toMatchObject({ code: 'CHUNK_OFFSET_MISMATCH' });
  expect(host.cancelled).toEqual(['imp-test-1']);
});

test('a host that does not open every manifest entry is rejected and cancelled', async () => {
  const host = new FakeHost();
  host.skipEntries = true;
  await expect(importDatasetToHost(host, dataset([record('rec-mismatch', 'ACGT'.repeat(100))])))
    .rejects.toMatchObject({ code: 'NATIVE_IMPORT_MISMATCH' });
  expect(host.cancelled).toEqual(['imp-test-1']);
});

test('native staging uses real transfer ownership and leaves the active worker and store intact on host failure', async () => {
  const store = new InMemoryStore();
  const app = new Application(store, () => new InProcessWorker());
  const files = (name: string) => [{ sourceFileId: name, displayName: name + '.fasta', bytes: new TextEncoder().encode('>' + name + '\n' + 'ACGT'.repeat(100)).buffer as ArrayBuffer }];
  await app.import(files('old'));
  const old = await app.view({ focusBp: 12 });
  const worker = app.client;
  const pointer = await store.readActiveDataset();
  const host = new FakeHost(); host.failWrite = true;
  await expect(importNativeDataset(app, host, files('candidate'))).rejects.toMatchObject({ code: 'CHUNK_OFFSET_MISMATCH' });
  expect(app.client).toBe(worker);
  expect(app.snapshot).toBe(old);
  expect(await store.readActiveDataset()).toEqual(pointer);
  expect((await app.view({ focusBp: 20 })).record.id).toBe(old.record.id);
  host.failWrite = false;
  host.commitImport = async () => ({ status: 'committed', datasetId: host.manifest!.dataset.datasetId, datasetRevision: host.manifest!.dataset.datasetRevision });
  await importNativeDataset(app, host, files('new'));
  expect(app.client).not.toBe(worker);
  expect((await app.view()).record.name).toBe('new');
  app.dispose();
});
