/**
 * Encode a parsed dataset into a `.dnawall` archive.
 *
 * Layout (all paths relative, every entry registered in `manifest.json`):
 *
 *   manifest.json
 *   diagnostics.json
 *   records/<recordId>/sequence.bin      ASCII, one IUPAC base per byte
 *   records/<recordId>/features.json     Feature[]
 *   records/<recordId>/metadata.json     Record<string, string[]>
 *   indices/<recordId>/tiles.json        StatisticsTile[] (256-bin chunks)
 *
 * Writing is deterministic: entries are emitted in lexical path order with a
 * fixed ZIP timestamp, so the same dataset always produces the same bytes.
 */

import type { DatasetManifest, Diagnostic, ParsedDataset, ParsedRecord, StatisticsTile } from '../types.ts';
import { PackageError } from './errors.ts';
import { writeZip, type ZipWriteEntry } from './zip.ts';
import {
  MANIFEST_ENTRY_PATH,
  PACKAGE_FORMAT,
  PACKAGE_LIMITS,
  PACKAGE_SCHEMA_VERSION,
  RECORD_ID_PATTERN,
  type PackageEntry,
  type PackageEntryRole,
  type PackageManifest,
} from './types.ts';
import { buildTilesHierarchy } from '../tiles.ts';
import { sha256Hex } from './hash.ts';

/** Level-0 bin count stored in one `indices` tile (contract: "≤256 bins"). */
export const TILE_BINS_PER_FILE = 256;

export interface EncodeDatasetOptions {
  importerVersion?: string;
  algorithmVersions?: Record<string, string>;
  /** Override the tile hierarchy (tests inject fixtures); default is computed. */
  tilesFor?: (record: ParsedRecord) => StatisticsTile[];
  /** Host fixture packages may declare navigation supplied by their live bridge. */
  navigationState?: boolean;
}

export interface EncodedPackage {
  bytes: Uint8Array;
  manifest: PackageManifest;
  sha256: string;
}

const ascii = new TextEncoder();
const jsonEncoder = new TextEncoder();

function sequenceBytes(record: ParsedRecord): Uint8Array {
  const length = record.sequence.length;
  if (length !== record.summary.lengthBp) {
    throw new PackageError(
      'PACKAGE_RECORD_MISMATCH',
      `record ${record.summary.id} declares ${record.summary.lengthBp} bp but carries ${length} bases`,
      record.summary.id,
    );
  }
  for (let i = 0; i < length; i++) {
    const byte = record.sequence[i] ?? 0;
    if (byte < 0x41 || byte > 0x5a) {
      throw new PackageError(
        'PACKAGE_SEQUENCE_INVALID',
        `record ${record.summary.id} has a non-uppercase-ASCII base at offset ${i}`,
        record.summary.id,
      );
    }
  }
  return record.sequence.slice();
}

function jsonBytes(value: unknown): Uint8Array {
  return jsonEncoder.encode(JSON.stringify(value));
}

/**
 * Split a per-level tile into ≤`TILE_BINS_PER_FILE` chunks so a reader can
 * fetch one tile at a time. Bin coordinates stay absolute; only `tileIndex`
 * and the bin slice change.
 */
export function chunkTiles(tiles: readonly StatisticsTile[]): StatisticsTile[] {
  const out: StatisticsTile[] = [];
  // tileIndex is per level and must be globally unique within that level.
  const nextIndex = new Map<number, number>();
  for (const tile of tiles) {
    const first = nextIndex.get(tile.level) ?? 0;
    const chunkCount = Math.max(1, Math.ceil(tile.bins.length / TILE_BINS_PER_FILE));
    for (let index = 0; index < chunkCount; index++) {
      const bins = tile.bins.slice(index * TILE_BINS_PER_FILE, (index + 1) * TILE_BINS_PER_FILE);
      if (bins.length === 0 && tile.bins.length > 0) continue;
      out.push({ ...tile, tileIndex: first + index, bins });
    }
    nextIndex.set(tile.level, first + chunkCount);
  }
  return out;
}

/**
 * Decode ASCII bytes to a string in bounded chunks. Spreading a multi-megabyte
 * array into `String.fromCharCode(...)` overflows the argument limit and throws
 * a RangeError, which a 20 Mb reference would hit immediately.
 */
const DECODE_CHUNK = 8192;

function asciiFromBytes(bytes: Uint8Array): string {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += DECODE_CHUNK) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + DECODE_CHUNK));
  }
  return text;
}

/** Encode a dataset into archive bytes plus the manifest that was written. */
export async function encodeDatasetPackage(
  dataset: ParsedDataset,
  options: EncodeDatasetOptions = {},
): Promise<EncodedPackage> {
  const seen = new Set<string>();
  for (const record of dataset.records) {
    if (!RECORD_ID_PATTERN.test(record.summary.id)) {
      throw new PackageError(
        'PACKAGE_RECORD_MISMATCH',
        `record id "${record.summary.id}" is not usable as a package directory`,
      );
    }
    if (seen.has(record.summary.id)) {
      throw new PackageError('PACKAGE_RECORD_MISMATCH', `duplicate record id "${record.summary.id}"`);
    }
    seen.add(record.summary.id);
  }

  const payloads: Array<{ path: string; role: PackageEntryRole; data: Uint8Array }> = [];
  let hasSequence = false;
  let hasFeatures = false;
  let hasTiles = false;

  for (const record of dataset.records) {
    const id = record.summary.id;
    if (record.sequence.length > 0) {
      payloads.push({ path: `records/${id}/sequence.bin`, role: 'sequence', data: sequenceBytes(record) });
      hasSequence = true;
    }
    payloads.push({ path: `records/${id}/features.json`, role: 'features', data: jsonBytes(record.features) });
    if (record.features.length > 0) hasFeatures = true;
    payloads.push({ path: `records/${id}/metadata.json`, role: 'metadata', data: jsonBytes(record.rawMetadata) });
    if (record.sequence.length > 0) {
      const tiles = options.tilesFor
        ? options.tilesFor(record)
        : buildTilesHierarchy(
            dataset.manifest.datasetRevision,
            id,
            asciiFromBytes(record.sequence),
            record.summary.lengthBp,
          );
      const chunked = chunkTiles(tiles);
      if (chunked.length > 0) hasTiles = true;
      payloads.push({ path: `indices/${id}/tiles.json`, role: 'index', data: jsonBytes(chunked) });
    }
  }

  payloads.push({ path: 'diagnostics.json', role: 'diagnostics', data: jsonBytes(dataset.diagnostics) });

  payloads.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const entries: PackageEntry[] = [];
  for (const payload of payloads) {
    entries.push({
      path: payload.path,
      role: payload.role,
      byteLength: payload.data.length,
      sha256: await sha256Hex(payload.data),
    });
  }

  const manifestDataset: DatasetManifest = {
    ...dataset.manifest,
    importerVersion: options.importerVersion ?? dataset.manifest.importerVersion,
    algorithmVersions: options.algorithmVersions ?? dataset.manifest.algorithmVersions,
    capabilities: {
      sequence: hasSequence,
      features: hasFeatures,
      statisticsTiles: hasTiles,
      navigationState: options.navigationState ?? false,
    },
  };

  const manifest: PackageManifest = {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    packageFormat: PACKAGE_FORMAT,
    dataset: manifestDataset,
    entries,
  };

  const zipEntries: ZipWriteEntry[] = [
    { path: MANIFEST_ENTRY_PATH, data: jsonBytes(manifest) },
    ...payloads.map((payload) => ({ path: payload.path, data: payload.data })),
  ];

  const total = zipEntries.reduce((sum, entry) => sum + entry.data.length, 0);
  if (total > PACKAGE_LIMITS.maxTotalUncompressedBytes) {
    throw new PackageError(
      'PACKAGE_TOO_LARGE',
      `package payload is ${total} bytes (limit ${PACKAGE_LIMITS.maxTotalUncompressedBytes})`,
    );
  }

  const bytes = writeZip(zipEntries);
  return { bytes, manifest, sha256: await sha256Hex(bytes) };
}

export { ascii as packageAsciiEncoder };
