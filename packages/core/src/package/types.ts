/**
 * Public shapes of the `.dnawall` package container (see
 * `docs/interface-contracts.md` §"数据包"). The container is a ZIP archive
 * whose `manifest.json` registers every other entry with its byte length and
 * SHA-256, so a partially written or tampered package cannot be silently
 * loaded.
 */

import type { Diagnostic, Feature, RecordSummary, StatisticsTile, DatasetManifest } from '../types.ts';

/** Extension of a GenomeWallpaper data package. */
export const PACKAGE_FILE_EXTENSION = '.dnawall';
/** Marker stored in `manifest.json#packageFormat`. */
export const PACKAGE_FORMAT = 'dnawall';
/** Current container schema version. */
export const PACKAGE_SCHEMA_VERSION = 1;
/** Name of the unregistered (self-describing) manifest entry. */
export const MANIFEST_ENTRY_PATH = 'manifest.json';

export type PackageEntryRole = 'sequence' | 'features' | 'metadata' | 'index' | 'source' | 'diagnostics';

export interface PackageEntry {
  path: string;
  role: PackageEntryRole;
  byteLength: number;
  sha256: string;
}

export interface PackageManifest {
  schemaVersion: 1;
  packageFormat: 'dnawall';
  dataset: DatasetManifest;
  entries: PackageEntry[];
}

/** One record as stored in (and read back from) a package. */
export interface PackageRecord {
  summary: RecordSummary;
  /** ASCII IUPAC bytes, one byte per base; empty when the record has no sequence. */
  sequence: Uint8Array;
  features: Feature[];
  metadata: Record<string, string[]>;
  tiles: StatisticsTile[];
}

export interface DatasetPackage {
  manifest: PackageManifest;
  records: PackageRecord[];
  diagnostics: Diagnostic[];
  /** SHA-256 of the whole archive, for the export report (never stored inside). */
  packageSha256: string;
}

export type PackageDecodeResult =
  | { status: 'success'; package: DatasetPackage }
  | { status: 'error'; code: string; message: string; diagnostics: Diagnostic[] };

/** Hard container limits; a package that exceeds one is rejected, never truncated. */
export const PACKAGE_LIMITS = {
  /** Summed uncompressed bytes of all entries (512 MiB). */
  maxTotalUncompressedBytes: 512 * 1024 * 1024,
  /** Single entry ceiling (256 MiB; the largest legitimate entry is a 20 Mb sequence). */
  maxEntryUncompressedBytes: 256 * 1024 * 1024,
  /** Entry count ceiling. */
  maxEntries: 4096,
  /** `manifest.json` is JSON metadata, never a payload. */
  maxManifestBytes: 8 * 1024 * 1024,
} as const;

/** Record ids become directory names, so they are restricted to a safe alphabet. */
export const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
