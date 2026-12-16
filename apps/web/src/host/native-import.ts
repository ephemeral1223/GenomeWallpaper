/**
 * Commits an already parsed dataset to the desktop host (task 08).
 *
 * The host accepts package entry bytes, not arbitrary files: the page encodes
 * the dataset with the same core encoder the browser export uses, then writes
 * the exact archive payload entries through the transactional import session.
 * A failure leaves the previously committed dataset untouched.
 */
import { encodeDatasetPackage, readZip, PACKAGE_LIMITS, type PackageManifest, type ParsedDataset } from '../../../../packages/core/src/index.ts';
import { base64Encode, NativeHostError, type BeginImportReply, type CommitImportReply, type WriteImportReply } from './native-host.ts';
import type { Application } from '../client/application.ts';

export async function importNativeDataset(application: Application, host: NativeImportHost, files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }>): Promise<void> {
  const dataset = await application.prepareImport(files);
  await importDatasetToHost(host, dataset);
  await application.attachExternal(dataset);
}

export interface NativeImportHost {
  beginImport(manifest: PackageManifest): Promise<BeginImportReply>;
  writeImportChunk(importSessionId: string, entryId: string, offset: number, bytesBase64: string): Promise<WriteImportReply>;
  commitImport(importSessionId: string): Promise<CommitImportReply>;
  cancelImport(importSessionId: string): Promise<unknown>;
}

const WRITE_CHUNK = 128 * 1024;

export async function importDatasetToHost(host: NativeImportHost, dataset: ParsedDataset): Promise<CommitImportReply> {
  const encoded = await encodeDatasetPackage(dataset);
  const archive = await readZip(encoded.bytes, {
    maxTotalUncompressedBytes: PACKAGE_LIMITS.maxTotalUncompressedBytes,
    maxEntryUncompressedBytes: PACKAGE_LIMITS.maxEntryUncompressedBytes,
    maxEntries: PACKAGE_LIMITS.maxEntries,
  });
  const payloads = new Map<string, Uint8Array>();
  for (const file of archive) if (file.path !== 'manifest.json') payloads.set(file.path, file.data);
  const begin = await host.beginImport(encoded.manifest);
  try {
    if (begin.entries.length !== encoded.manifest.entries.length) throw new NativeHostError('NATIVE_IMPORT_MISMATCH', 'host did not accept every package entry');
    for (const entry of encoded.manifest.entries) {
      const payload = payloads.get(entry.path);
      if (!payload) throw new NativeHostError('NATIVE_IMPORT_MISMATCH', 'encoded package is missing ' + entry.path);
      if (payload.byteLength !== entry.byteLength) throw new NativeHostError('NATIVE_IMPORT_MISMATCH', 'entry length does not match its manifest: ' + entry.path);
      const target = begin.entries.find(candidate => candidate.path === entry.path);
      if (!target) throw new NativeHostError('NATIVE_IMPORT_MISMATCH', 'host did not open ' + entry.path);
      for (let offset = 0; offset < payload.byteLength; offset += WRITE_CHUNK) {
        const chunk = payload.subarray(offset, Math.min(offset + WRITE_CHUNK, payload.byteLength));
        const reply = await host.writeImportChunk(begin.importSessionId, target.entryId, offset, base64Encode(chunk));
        if (reply.acceptedBytes !== chunk.byteLength || reply.nextOffset !== offset + chunk.byteLength) throw new NativeHostError('NATIVE_IMPORT_MISMATCH', 'host accepted an unexpected number of bytes for ' + entry.path);
      }
    }
    const committed = await host.commitImport(begin.importSessionId);
    if (committed.status !== 'committed') throw new NativeHostError('NATIVE_IMPORT_MISMATCH', 'host did not commit the import');
    return committed;
  } catch (error) {
    try { await host.cancelImport(begin.importSessionId); } catch { /* The original failure is the actionable one. */ }
    throw error;
  }
}
