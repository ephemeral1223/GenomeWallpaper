/**
 * Read and validate a `.dnawall` archive.
 *
 * Decoding is all-or-nothing: the archive is rejected unless every entry is
 * registered in `manifest.json`, matches its declared length and SHA-256, and
 * parses into the shapes the rest of the product expects. Nothing is written
 * anywhere; the caller decides how to commit the result.
 */

import type {
  Diagnostic,
  Feature,
  RecordSummary,
  StatisticsTile,
  DatasetManifest,
} from '../types.ts';
import { PackageError } from './errors.ts';
import { readZip } from './zip.ts';
import { sha256Hex } from './hash.ts';
import {
  MANIFEST_ENTRY_PATH,
  PACKAGE_FORMAT,
  PACKAGE_LIMITS,
  PACKAGE_SCHEMA_VERSION,
  RECORD_ID_PATTERN,
  type PackageDecodeResult,
  type PackageEntry,
  type PackageEntryRole,
  type PackageManifest,
  type PackageRecord,
} from './types.ts';

const ENTRY_ROLES: ReadonlySet<string> = new Set<PackageEntryRole>([
  'sequence',
  'features',
  'metadata',
  'index',
  'source',
  'diagnostics',
]);

const jsonDecoder = new TextDecoder('utf-8', { fatal: true });

function parseJson(bytes: Uint8Array, path: string): unknown {
  let text: string;
  try {
    text = jsonDecoder.decode(bytes);
  } catch {
    throw new PackageError('PACKAGE_JSON_INVALID', 'entry is not valid UTF-8', path);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new PackageError(
      'PACKAGE_JSON_INVALID',
      `entry is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      path,
    );
  }
}

function asObject(value: unknown, path: string, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PackageError('PACKAGE_JSON_INVALID', `${what} must be a JSON object`, path);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown, path: string, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new PackageError('PACKAGE_JSON_INVALID', `${what} must be a JSON array`, path);
  }
  return value;
}

function readString(value: unknown, path: string, what: string): string {
  if (typeof value !== 'string') {
    throw new PackageError('PACKAGE_JSON_INVALID', `${what} must be a string`, path);
  }
  return value;
}

function readRecordSummary(value: unknown, path: string): RecordSummary {
  const summary = asObject(value, path, 'record summary');
  const id = readString(summary.id, path, 'record summary id');
  if (!RECORD_ID_PATTERN.test(id)) {
    throw new PackageError('PACKAGE_RECORD_MISMATCH', `record id "${id}" is not a safe package id`, path);
  }
  const lengthBp = summary.lengthBp;
  if (typeof lengthBp !== 'number' || !Number.isSafeInteger(lengthBp) || lengthBp < 0) {
    throw new PackageError('PACKAGE_RECORD_MISMATCH', `record ${id} has an invalid lengthBp`, path);
  }
  readString(summary.name, path, 'record summary name');
  return summary as unknown as RecordSummary;
}

function readManifest(bytes: Uint8Array): PackageManifest {
  if (bytes.length > PACKAGE_LIMITS.maxManifestBytes) {
    throw new PackageError('PACKAGE_MANIFEST_INVALID', 'manifest.json is too large', MANIFEST_ENTRY_PATH);
  }
  const raw = asObject(parseJson(bytes, MANIFEST_ENTRY_PATH), MANIFEST_ENTRY_PATH, 'manifest');
  if (raw.schemaVersion !== PACKAGE_SCHEMA_VERSION) {
    throw new PackageError(
      'PACKAGE_MANIFEST_INVALID',
      `unsupported schemaVersion ${String(raw.schemaVersion)}`,
      MANIFEST_ENTRY_PATH,
    );
  }
  if (raw.packageFormat !== PACKAGE_FORMAT) {
    throw new PackageError(
      'PACKAGE_MANIFEST_INVALID',
      `packageFormat must be "${PACKAGE_FORMAT}"`,
      MANIFEST_ENTRY_PATH,
    );
  }
  const datasetObject = asObject(raw.dataset, MANIFEST_ENTRY_PATH, 'dataset');
  const records = asArray(datasetObject.records, MANIFEST_ENTRY_PATH, 'dataset.records');
  const recordIds = new Set<string>();
  for (const entry of records) {
    const summary = readRecordSummary(entry, MANIFEST_ENTRY_PATH);
    if (recordIds.has(summary.id)) {
      throw new PackageError('PACKAGE_RECORD_MISMATCH', `duplicate record id "${summary.id}"`, MANIFEST_ENTRY_PATH);
    }
    recordIds.add(summary.id);
  }
  const entries = asArray(raw.entries, MANIFEST_ENTRY_PATH, 'manifest.entries');
  const parsedEntries: PackageEntry[] = [];
  for (const value of entries) {
    const entry = asObject(value, MANIFEST_ENTRY_PATH, 'manifest entry');
    const path = readString(entry.path, MANIFEST_ENTRY_PATH, 'manifest entry path');
    const role = readString(entry.role, MANIFEST_ENTRY_PATH, 'manifest entry role');
    if (!ENTRY_ROLES.has(role)) {
      throw new PackageError('PACKAGE_MANIFEST_INVALID', `unknown entry role "${role}"`, path);
    }
    if (typeof entry.byteLength !== 'number' || !Number.isSafeInteger(entry.byteLength) || entry.byteLength < 0) {
      throw new PackageError('PACKAGE_MANIFEST_INVALID', 'entry byteLength must be a non-negative integer', path);
    }
    const digest = readString(entry.sha256, MANIFEST_ENTRY_PATH, 'manifest entry sha256');
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      throw new PackageError('PACKAGE_MANIFEST_INVALID', 'entry sha256 must be 64 lowercase hex characters', path);
    }
    if (path === MANIFEST_ENTRY_PATH) {
      throw new PackageError('PACKAGE_MANIFEST_INVALID', 'manifest.json must not register itself', path);
    }
    parsedEntries.push({ path, role: role as PackageEntryRole, byteLength: entry.byteLength, sha256: digest });
  }
  const manifest: PackageManifest = {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    packageFormat: PACKAGE_FORMAT,
    dataset: datasetObject as unknown as DatasetManifest,
    entries: parsedEntries,
  };
  return manifest;
}

function expectObjectOfStringArrays(value: unknown, path: string): Record<string, string[]> {
  const raw = asObject(value, path, 'metadata');
  const out: Record<string, string[]> = {};
  for (const [key, item] of Object.entries(raw)) {
    const values = asArray(item, path, `metadata "${key}"`);
    out[key] = values.map((v) => readString(v, path, `metadata "${key}" value`));
  }
  return out;
}

function expectSequence(bytes: Uint8Array, recordId: string, lengthBp: number, path: string): Uint8Array {
  if (bytes.length !== lengthBp) {
    throw new PackageError(
      'PACKAGE_RECORD_MISMATCH',
      `record ${recordId} declares ${lengthBp} bp but sequence.bin holds ${bytes.length} bytes`,
      path,
    );
  }
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    if (byte < 0x41 || byte > 0x5a) {
      throw new PackageError(
        'PACKAGE_SEQUENCE_INVALID',
        `record ${recordId} has a non-uppercase-ASCII base at offset ${i}`,
        path,
      );
    }
  }
  return bytes;
}

/** Validate and decode a package archive. */
export async function decodeDatasetPackage(bytes: Uint8Array): Promise<PackageDecodeResult> {
  try {
    const files = await readZip(bytes, {
      maxTotalUncompressedBytes: PACKAGE_LIMITS.maxTotalUncompressedBytes,
      maxEntryUncompressedBytes: PACKAGE_LIMITS.maxEntryUncompressedBytes,
      maxEntries: PACKAGE_LIMITS.maxEntries,
    });
    const byPath = new Map<string, Uint8Array>();
    for (const file of files) byPath.set(file.path, file.data);
    const manifestBytes = byPath.get(MANIFEST_ENTRY_PATH);
    if (!manifestBytes) {
      throw new PackageError('PACKAGE_MANIFEST_MISSING', 'archive has no manifest.json', MANIFEST_ENTRY_PATH);
    }
    const manifest = readManifest(manifestBytes);

    const registered = new Set<string>();
    for (const entry of manifest.entries) {
      if (registered.has(entry.path)) {
        throw new PackageError('PACKAGE_ENTRY_DUPLICATE', `entry registered twice: ${entry.path}`, entry.path);
      }
      registered.add(entry.path);
      const data = byPath.get(entry.path);
      if (!data) {
        throw new PackageError('PACKAGE_ENTRY_MISSING', 'registered entry is absent from the archive', entry.path);
      }
      if (data.length !== entry.byteLength) {
        throw new PackageError(
          'PACKAGE_ENTRY_HASH_MISMATCH',
          `entry declares ${entry.byteLength} bytes but holds ${data.length}`,
          entry.path,
        );
      }
      const digest = await sha256Hex(data);
      if (digest !== entry.sha256) {
        throw new PackageError('PACKAGE_ENTRY_HASH_MISMATCH', 'entry SHA-256 does not match the manifest', entry.path);
      }
    }
    for (const path of byPath.keys()) {
      if (path === MANIFEST_ENTRY_PATH) continue;
      if (!registered.has(path)) {
        throw new PackageError('PACKAGE_ENTRY_UNREGISTERED', 'archive contains an entry the manifest does not list', path);
      }
    }

    const diagnosticsPath = manifest.entries.find((entry) => entry.role === 'diagnostics')?.path;
    const diagnostics: Diagnostic[] = diagnosticsPath
      ? (asArray(parseJson(byPath.get(diagnosticsPath) ?? new Uint8Array(), diagnosticsPath), diagnosticsPath, 'diagnostics') as Diagnostic[])
      : [];

    const records: PackageRecord[] = [];
    const featureIds = new Set<string>();
    for (const summary of manifest.dataset.records) {
      const prefix = `records/${summary.id}/`;
      const sequencePath = `${prefix}sequence.bin`;
      const sequenceBytes = byPath.get(sequencePath);
      let sequence: Uint8Array = new Uint8Array(0);
      if (sequenceBytes) {
        sequence = expectSequence(sequenceBytes.slice(), summary.id, summary.lengthBp, sequencePath);
      } else if (manifest.dataset.capabilities.sequence) {
        throw new PackageError(
          'PACKAGE_RECORD_MISMATCH',
          `record ${summary.id} has no sequence.bin although the manifest claims sequence data`,
          sequencePath,
        );
      }

      const featuresPath = `${prefix}features.json`;
      const featuresRaw = byPath.get(featuresPath);
      const features = featuresRaw
        ? (asArray(parseJson(featuresRaw, featuresPath), featuresPath, 'features') as Feature[])
        : [];
      for (const feature of features) {
        const featureObject = asObject(feature, featuresPath, 'feature');
        const featureId = readString(featureObject.id, featuresPath, 'feature id');
        if (featureObject.recordId !== summary.id) {
          throw new PackageError(
            'PACKAGE_RECORD_MISMATCH',
            `feature ${featureId} belongs to record ${String(featureObject.recordId)}, not ${summary.id}`,
            featuresPath,
          );
        }
        if (featureIds.has(featureId)) {
          throw new PackageError('PACKAGE_JSON_INVALID', `duplicate feature id "${featureId}"`, featuresPath);
        }
        featureIds.add(featureId);
      }

      const metadataPath = `${prefix}metadata.json`;
      const metadataRaw = byPath.get(metadataPath);
      const metadata = metadataRaw ? expectObjectOfStringArrays(parseJson(metadataRaw, metadataPath), metadataPath) : {};

      const tilesPath = `indices/${summary.id}/tiles.json`;
      const tilesRaw = byPath.get(tilesPath);
      const tiles = tilesRaw
        ? (asArray(parseJson(tilesRaw, tilesPath), tilesPath, 'tiles') as StatisticsTile[])
        : [];

      records.push({ summary, sequence, features, metadata, tiles });
    }

    return {
      status: 'success',
      package: { manifest, records, diagnostics, packageSha256: await sha256Hex(bytes) },
    };
  } catch (error) {
    if (error instanceof PackageError) {
      return {
        status: 'error',
        code: error.code,
        message: error.path ? `${error.message} (${error.path})` : error.message,
        diagnostics: [
          { code: error.code, severity: 'error', message: error.message },
        ],
      };
    }
    return {
      status: 'error',
      code: 'PACKAGE_INTERNAL_ERROR',
      message: error instanceof Error ? error.message : String(error),
      diagnostics: [
        {
          code: 'PACKAGE_INTERNAL_ERROR',
          severity: 'error',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
}
