/**
 * IndexedDB-backed `Store`. Every dataset commit is one readwrite transaction
 * over all five stores, so a failed commit leaves the previously committed
 * dataset untouched instead of half-written. Sequences live only in the block
 * store (64 KiB chunks) and features only in the feature store; `readDataset`
 * reassembles them, which keeps one copy of the reference on disk.
 *
 * Schema (created on upgrade):
 *   datasets   keyPath 'datasetId'
 *   blocks     keyPath ['datasetId','recordId','blockIndex']
 *   blocksMeta keyPath ['datasetId','recordId']
 *   features   keyPath ['datasetId','recordId']
 *   tiles      keyPath ['datasetId','recordId']
 *   meta       keyPath 'key'   (single 'active' row: the last committed dataset)
 */
import type {
  Feature,
  FeaturePage,
  ParsedDataset,
  ParsedRecord,
  StatisticsTile,
} from '@genome-wallpaper/core';
import type {
  ActiveDataset,
  Store,
  CommitDataset,
  SequenceBlockEntry,
  RecordBlocks,
  StoreStats,
} from './types.ts';

const DB_NAME = 'genome-wallpaper';
const DB_VERSION = 1;
const STORES = ['datasets', 'blocks', 'blocksMeta', 'features', 'tiles', 'meta'] as const;

/** Explicit store failure: callers must surface it, never fall back silently. */
export class StoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

export interface IndexedDBStoreOptions {
  /** Injected for tests; defaults to the global `indexedDB` when present. */
  factory?: IDBFactory | null;
  dbName?: string;
}

interface DatasetRow {
  datasetId: string;
  datasetRevision: string;
  manifest: ParsedDataset['manifest'];
  records: Array<Pick<ParsedRecord, 'summary' | 'rawMetadata'>>;
  diagnostics: ParsedDataset['diagnostics'];
}

interface FeatureRow {
  datasetId: string;
  recordId: string;
  datasetRevision: string;
  features: Feature[];
  total: number;
}

interface TileRow {
  datasetId: string;
  recordId: string;
  tiles: StatisticsTile[];
}

interface ActiveRow extends ActiveDataset {
  key: 'active';
}

export class IndexedDBStore implements Store {
  readonly name = 'indexeddb';
  static readonly stores = STORES;
  static readonly dbName = DB_NAME;
  static readonly dbVersion = DB_VERSION;

  private readonly factory: IDBFactory | null;
  private readonly dbName: string;
  private db: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;

  constructor(options: IndexedDBStoreOptions = {}) {
    this.factory =
      options.factory !== undefined
        ? options.factory
        : typeof indexedDB === 'undefined'
          ? null
          : indexedDB;
    this.dbName = options.dbName ?? DB_NAME;
  }

  /** Close the connection (the next call reopens it). */
  close(): void {
    this.db?.close();
    this.db = null;
    this.opening = null;
  }

  async commitDataset(commit: CommitDataset): Promise<void> {
    const db = await this.database();
    const features: FeatureRow[] = commit.parsed.records.map((record) => ({
      datasetId: commit.datasetId,
      recordId: record.summary.id,
      datasetRevision: commit.datasetRevision,
      features: record.features,
      total: record.features.length,
    }));
    const dataset: DatasetRow = {
      datasetId: commit.datasetId,
      datasetRevision: commit.datasetRevision,
      manifest: commit.parsed.manifest,
      records: commit.parsed.records.map((record) => ({
        summary: record.summary,
        rawMetadata: record.rawMetadata,
      })),
      diagnostics: commit.parsed.diagnostics,
    };

    await this.write(db, STORES, (tx) => {
      tx.objectStore('datasets').put(dataset);
      tx.objectStore('meta').put({ key: 'active', datasetId: commit.datasetId, datasetRevision: commit.datasetRevision } satisfies ActiveRow);
      // Drop every row of any previous commit for this datasetId first, so a
      // commit that shrinks the dataset cannot leave orphan blocks or features.
      tx.objectStore('blocks').delete(prefixRange(commit.datasetId, undefined));
      tx.objectStore('blocksMeta').delete(prefixRange(commit.datasetId, undefined));
      tx.objectStore('features').delete(prefixRange(commit.datasetId, undefined));
      tx.objectStore('tiles').delete(prefixRange(commit.datasetId, undefined));
      for (const block of commit.blocks) {
        tx.objectStore('blocks').put({
          datasetId: commit.datasetId,
          recordId: block.recordId,
          blockIndex: block.blockIndex,
          start: block.start,
          end: block.end,
          data: block.data,
        });
      }
      for (const meta of commit.blocksMeta) {
        tx.objectStore('blocksMeta').put({ datasetId: commit.datasetId, ...meta });
      }
      for (const row of features) tx.objectStore('features').put(row);
    });
  }

  async readActiveDataset(): Promise<ActiveDataset | null> {
    const db = await this.database();
    const row = await this.read<ActiveRow | undefined>(db, 'meta', (store) => store.get('active'));
    if (!row) return null;
    return { datasetId: row.datasetId, datasetRevision: row.datasetRevision };
  }

  async readDataset(datasetId: string): Promise<ParsedDataset | null> {
    const db = await this.database();
    const row = await this.read<DatasetRow | undefined>(db, 'datasets', (store) =>
      store.get(datasetId),
    );
    if (!row) return null;
    const records: ParsedRecord[] = [];
    for (const stored of row.records) {
      const lengthBp = stored.summary.lengthBp;
      const [featureRow, meta, blocks] = await Promise.all([
        this.read<FeatureRow | undefined>(db, 'features', (store) =>
          store.get([datasetId, stored.summary.id]),
        ),
        this.read<RecordBlocks | undefined>(db, 'blocksMeta', (store) =>
          store.get([datasetId, stored.summary.id]),
        ),
        this.readBlocks(datasetId, stored.summary.id, 0, lengthBp),
      ]);
      if (!meta) {
        throw new StoreError(
          'STORE_INCOMPLETE',
          `dataset '${datasetId}' has no block metadata for record '${stored.summary.id}'`,
        );
      }
      if (blocks.length !== meta.blockCount) {
        throw new StoreError(
          'STORE_INCOMPLETE',
          `dataset '${datasetId}' record '${stored.summary.id}' is missing blocks: expected ${meta.blockCount}, found ${blocks.length}`,
        );
      }
      const sequence = new Uint8Array(lengthBp);
      for (const block of blocks) {
        const data = block.data.subarray(0, Math.max(0, Math.min(block.end, lengthBp) - block.start));
        if (block.start + data.byteLength > lengthBp) {
          throw new StoreError(
            'STORE_INCOMPLETE',
            `dataset '${datasetId}' record '${stored.summary.id}' block ${block.blockIndex} overruns the reference`,
          );
        }
        sequence.set(data, block.start);
      }
      records.push({
        summary: stored.summary,
        sequence,
        features: featureRow?.features ?? [],
        rawMetadata: stored.rawMetadata,
      });
    }
    return { manifest: row.manifest, records, diagnostics: row.diagnostics };
  }

  async readBlock(
    datasetId: string,
    recordId: string,
    blockIndex: number,
  ): Promise<SequenceBlockEntry | null> {
    const db = await this.database();
    const row = await this.read<
      (SequenceBlockEntry & { datasetId: string; recordId: string }) | undefined
    >(db, 'blocks', (store) => store.get([datasetId, recordId, blockIndex]));
    if (!row) return null;
    return {
      recordId: row.recordId,
      blockIndex: row.blockIndex,
      start: row.start,
      end: row.end,
      data: row.data,
    };
  }

  async readBlocks(
    datasetId: string,
    recordId: string,
    start: number,
    end: number,
  ): Promise<SequenceBlockEntry[]> {
    const db = await this.database();
    const rows = await this.read<
      Array<SequenceBlockEntry & { datasetId: string; recordId: string }>
    >(db, 'blocks', (store) => store.getAll(prefixRange(datasetId, recordId)));
    return rows
      .filter((row) => row.end > start && row.start < end)
      .sort((a, b) => a.blockIndex - b.blockIndex)
      .map((row) => ({
        recordId: row.recordId,
        blockIndex: row.blockIndex,
        start: row.start,
        end: row.end,
        data: row.data,
      }));
  }

  async readBlocksMeta(datasetId: string, recordId: string): Promise<RecordBlocks | null> {
    const db = await this.database();
    const row = await this.read<(RecordBlocks & { datasetId: string }) | undefined>(
      db,
      'blocksMeta',
      (store) => store.get([datasetId, recordId]),
    );
    if (!row) return null;
    const { datasetId: _ignored, ...meta } = row;
    return meta;
  }

  async readFeatures(
    datasetId: string,
    recordId: string,
    offset: number,
    limit: number,
  ): Promise<FeaturePage | null> {
    const db = await this.database();
    const row = await this.read<FeatureRow | undefined>(db, 'features', (store) =>
      store.get([datasetId, recordId]),
    );
    if (!row) return null;
    return {
      schemaVersion: 1,
      datasetRevision: row.datasetRevision,
      recordId,
      total: row.total,
      offset,
      limit,
      items: row.features.slice(offset, offset + limit),
    };
  }

  async writeTiles(datasetId: string, recordId: string, tiles: StatisticsTile[]): Promise<void> {
    const db = await this.database();
    await this.write(db, ['tiles'], (tx) => {
      const store = tx.objectStore('tiles');
      const request = store.get([datasetId, recordId]) as IDBRequest<TileRow | undefined>;
      request.onsuccess = () => {
        const merged = new Map<string, StatisticsTile>();
        for (const tile of request.result?.tiles ?? []) merged.set(tileKey(tile), tile);
        for (const tile of tiles) merged.set(tileKey(tile), tile);
        store.put({ datasetId, recordId, tiles: [...merged.values()] } satisfies TileRow);
      };
    });
  }

  async readTiles(datasetId: string, recordId: string): Promise<StatisticsTile[]> {
    const db = await this.database();
    const row = await this.read<TileRow | undefined>(db, 'tiles', (store) =>
      store.get([datasetId, recordId]),
    );
    return (row?.tiles ?? [])
      .slice()
      .sort((a, b) => a.level - b.level || a.tileIndex - b.tileIndex);
  }

  async stats(): Promise<StoreStats> {
    const db = await this.database();
    const [datasets, records, blocks] = await Promise.all([
      this.count(db, 'datasets'),
      this.count(db, 'blocksMeta'),
      this.count(db, 'blocks'),
    ]);
    return { datasets, records, blocks };
  }

  private async database(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    if (!this.factory) {
      throw new StoreError(
        'INDEXEDDB_UNAVAILABLE',
        'indexedDB is unavailable in this environment; the browser store cannot be opened',
      );
    }
    if (!this.opening) {
      this.opening = openDatabase(this.factory, this.dbName).then(
        (db) => {
          db.onversionchange = () => {
            db.close();
            this.db = null;
            this.opening = null;
          };
          this.db = db;
          return db;
        },
        (error: unknown) => {
          this.opening = null;
          throw toStoreError(error, 'INDEXEDDB_OPEN_FAILED');
        },
      );
    }
    return this.opening;
  }

  private async read<T>(
    db: IDBDatabase,
    store: (typeof STORES)[number],
    operation: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const tx = db.transaction(store, 'readonly');
    const request = operation(tx.objectStore(store));
    return requestResult<T>(request);
  }

  private async count(db: IDBDatabase, store: (typeof STORES)[number]): Promise<number> {
    const tx = db.transaction(store, 'readonly');
    return requestResult<number>(tx.objectStore(store).count());
  }

  /** Run a readwrite transaction; it commits only when every put succeeded. */
  private async write(
    db: IDBDatabase,
    stores: readonly (typeof STORES)[number][],
    attempt: (tx: IDBTransaction) => void,
  ): Promise<void> {
    const tx = db.transaction(stores, 'readwrite');
    // An abort also rejects `done`; when `attempt` throws we never await it,
    // so mark it handled here to keep the rejection from going unhandled.
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(toStoreError(tx.error, 'INDEXEDDB_TRANSACTION_ABORTED', 'store transaction aborted'));
      tx.onerror = () => {
        // The request-level handler below reports the concrete error; keep the
        // event from surfacing as an unhandled error on the transaction.
      };
    });
    done.catch(() => {});
    try {
      attempt(tx);
      await done;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // already finished; nothing to roll back
      }
      throw toStoreError(error, 'INDEXEDDB_TRANSACTION_FAILED');
    }
  }
}

function tileKey(tile: StatisticsTile): string {
  return `${tile.level}:${tile.tileIndex}`;
}

/**
 * Key range covering every composite key that starts with `datasetId`
 * (and `recordId` when given). Array keys sort after strings, so
 * `[datasetId, []]` is an exclusive-by-construction upper bound.
 */
function prefixRange(datasetId: string, recordId: string | undefined): IDBKeyRange {
  if (recordId === undefined) {
    return IDBKeyRange.bound([datasetId], [datasetId, []], false, true);
  }
  return IDBKeyRange.bound([datasetId, recordId], [datasetId, recordId, []], false, true);
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(toStoreError(request.error, 'INDEXEDDB_REQUEST_FAILED', 'store request failed'));
  });
}

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown, code = 'INDEXEDDB_OPEN_FAILED'): void => {
      if (settled) return;
      settled = true;
      reject(toStoreError(error, code));
    };
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(name, DB_VERSION);
    } catch (error) {
      fail(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('datasets')) {
        db.createObjectStore('datasets', { keyPath: 'datasetId' });
      }
      if (!db.objectStoreNames.contains('blocks')) {
        db.createObjectStore('blocks', { keyPath: ['datasetId', 'recordId', 'blockIndex'] });
      }
      if (!db.objectStoreNames.contains('blocksMeta')) {
        db.createObjectStore('blocksMeta', { keyPath: ['datasetId', 'recordId'] });
      }
      if (!db.objectStoreNames.contains('features')) {
        db.createObjectStore('features', { keyPath: ['datasetId', 'recordId'] });
      }
      if (!db.objectStoreNames.contains('tiles')) {
        db.createObjectStore('tiles', { keyPath: ['datasetId', 'recordId'] });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }
      settled = true;
      resolve(request.result);
    };
    request.onerror = () => fail(request.error);
    request.onblocked = () =>
      fail(new StoreError('INDEXEDDB_BLOCKED', `database '${name}' is blocked by another connection`));
  });
}

function toStoreError(
  error: unknown,
  code: string,
  fallback = 'store operation failed',
): StoreError {
  if (error instanceof StoreError) return error;
  if (error instanceof Error) {
    return new StoreError(code, error.message.length > 0 ? error.message : fallback);
  }
  return new StoreError(code, fallback);
}
