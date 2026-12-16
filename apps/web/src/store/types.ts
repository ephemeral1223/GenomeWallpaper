/**
 * Unified repository (task 04 R03/R06). A single `Store` interface abstracts
 * persistence so the worker/coordinator never depends on a specific backend.
 * `InMemoryStore` is the node-testable reference implementation (used in unit
 * tests and as a fallback); `IndexedDBStore` is the browser-backed adapter (a
 * real `indexedDB` gate, `NOT_TESTED` in an environment without it).
 */
import type {
  ParsedDataset,
  SequenceWindow,
  StatisticsTile,
  FeaturePage,
  Topology,
} from '@genome-wallpaper/core';

/** A stored sequence block: a fixed 64KiB chunk of a record's reference. */
export interface SequenceBlockEntry {
  recordId: string;
  blockIndex: number;
  /** 0-based half-open interval within the record reference. */
  start: number;
  end: number;
  /** ASCII bytes (shared ArrayBuffer view). */
  data: Uint8Array;
}

/** Per-record index/block metadata for quick lookup. */
export interface RecordBlocks {
  recordId: string;
  lengthBp: number;
  blockSizeBp: number;
  blockCount: number;
  featureCount: number;
  /** Imported topology; window extraction must not assume circular. */
  topology?: Topology;
}

/** Commit a full dataset atomically (replace prior contents for same datasetId). */
export interface CommitDataset {
  datasetId: string;
  datasetRevision: string;
  parsed: ParsedDataset;
  blocks: SequenceBlockEntry[];
  blocksMeta: RecordBlocks[];
}

export interface StoreStats {
  datasets: number;
  records: number;
  blocks: number;
}

/**
 * The dataset the app should reopen. It is written inside the same transaction
 * as the data, so a reader can never observe a pointer to a half-written
 * dataset; a failed commit leaves the previous pointer in place.
 */
export interface ActiveDataset {
  datasetId: string;
  datasetRevision: string;
}

/**
 * Persistence contract used by the coordinator. All writes are either a whole
 * `commitDataset` (atomic replace) or single-key writes; nothing reads partial
 * state between a commit and its acknowledgment.
 */
export interface Store {
  readonly name: string;
  /** Atomically replace (or create) one dataset. A `commitDataset` either
   *  fully applies or leaves prior committed state untouched. */
  commitDataset(commit: CommitDataset): Promise<void>;
  /** Read a dataset by id, or null when absent. */
  readDataset(datasetId: string): Promise<ParsedDataset | null>;
  /** The last successfully committed dataset, or null when nothing was ever committed. */
  readActiveDataset(): Promise<ActiveDataset | null>;
  /** Read a single sequence block (64KiB) of a record. */
  readBlock(
    datasetId: string,
    recordId: string,
    blockIndex: number,
  ): Promise<SequenceBlockEntry | null>;
  /** Read blocks spanning `[start,end)` on a record. */
  readBlocks(
    datasetId: string,
    recordId: string,
    start: number,
    end: number,
  ): Promise<SequenceBlockEntry[]>;
  /** Read a record's block metadata (length, block count, feature count). */
  readBlocksMeta(datasetId: string, recordId: string): Promise<RecordBlocks | null>;
  /** Page features for a record (sorted by start). */
  readFeatures(
    datasetId: string,
    recordId: string,
    offset: number,
    limit: number,
  ): Promise<FeaturePage | null>;
  /** Write computed statistic tiles for a record+level (idempotent). */
  writeTiles(datasetId: string, recordId: string, tiles: StatisticsTile[]): Promise<void>;
  readTiles(datasetId: string, recordId: string): Promise<StatisticsTile[]>;
  /** Global counters for evidence/sizing checks. */
  stats(): Promise<StoreStats>;
}
