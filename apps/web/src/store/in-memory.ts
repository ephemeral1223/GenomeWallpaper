/**
 * In-memory `Store` reference implementation. Pure JS, no DOM/IndexedDB:
 * this is what unit tests exercise and what environments without IndexedDB
 * fall back to. Writes are synchronous-under-await, commit is atomic via
 * single assignment.
 */
import type {
  ParsedDataset,
  FeaturePage,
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

export class InMemoryStore implements Store {
  readonly name = 'in-memory';

  private datasets = new Map<string, ParsedDataset>();
  private blocks = new Map<string, SequenceBlockEntry>(); // `${datasetId}:${recordId}:${blockIndex}`
  private blocksMeta = new Map<string, RecordBlocks>(); // `${datasetId}:${recordId}`
  private features = new Map<string, FeaturePage>(); // `${datasetId}:${recordId}`
  private tiles = new Map<string, StatisticsTile[]>(); // `${datasetId}:${recordId}`
  private active: ActiveDataset | null = null;

  async commitDataset(commit: CommitDataset): Promise<void> {
    // Build the new state first (so a throw never leaves a partial commit),
    // then apply as one batch.
    const nextBlocks = new Map(this.blocks);
    const nextBlocksMeta = new Map(this.blocksMeta);
    const nextFeatures = new Map(this.features);
    const nextTiles = new Map(this.tiles);
    const prefixB = `${commit.datasetId}:`;
    // Drop the previous dataset's rows.
    for (const key of [...nextBlocks.keys()]) if (key.startsWith(prefixB)) nextBlocks.delete(key);
    for (const key of [...nextBlocksMeta.keys()]) if (key.startsWith(prefixB)) nextBlocksMeta.delete(key);
    for (const key of [...nextFeatures.keys()]) if (key.startsWith(prefixB)) nextFeatures.delete(key);
    for (const key of [...nextTiles.keys()]) if (key.startsWith(prefixB)) nextTiles.delete(key);

    for (const blk of commit.blocks) {
      nextBlocks.set(`${commit.datasetId}:${blk.recordId}:${blk.blockIndex}`, blk);
    }
    for (const meta of commit.blocksMeta) {
      nextBlocksMeta.set(`${commit.datasetId}:${meta.recordId}`, meta);
    }
    for (const rec of commit.parsed.records) {
      nextFeatures.set(`${commit.datasetId}:${rec.summary.id}`, {
        schemaVersion: 1,
        datasetRevision: commit.datasetRevision,
        recordId: rec.summary.id,
        items: rec.features,
        total: rec.features.length,
        offset: 0,
        limit: rec.features.length,
      });
    }
    this.datasets.set(commit.datasetId, commit.parsed);
    this.active = { datasetId: commit.datasetId, datasetRevision: commit.datasetRevision };
    this.blocks = nextBlocks;
    this.blocksMeta = nextBlocksMeta;
    this.features = nextFeatures;
    this.tiles = nextTiles;
  }

  async readDataset(datasetId: string): Promise<ParsedDataset | null> {
    return this.datasets.get(datasetId) ?? null;
  }

  async readActiveDataset(): Promise<ActiveDataset | null> {
    return this.active ? { ...this.active } : null;
  }

  async readBlock(
    datasetId: string,
    recordId: string,
    blockIndex: number,
  ): Promise<SequenceBlockEntry | null> {
    return this.blocks.get(`${datasetId}:${recordId}:${blockIndex}`) ?? null;
  }

  async readBlocks(
    datasetId: string,
    recordId: string,
    start: number,
    end: number,
  ): Promise<SequenceBlockEntry[]> {
    const out: SequenceBlockEntry[] = [];
    for (const [key, blk] of this.blocks) {
      if (!key.startsWith(`${datasetId}:${recordId}:`)) continue;
      if (blk.end > start && blk.start < end) out.push(blk);
    }
    out.sort((a, b) => a.blockIndex - b.blockIndex);
    return out;
  }

  async readBlocksMeta(datasetId: string, recordId: string): Promise<RecordBlocks | null> {
    return this.blocksMeta.get(`${datasetId}:${recordId}`) ?? null;
  }

  async readFeatures(
    datasetId: string,
    recordId: string,
    offset: number,
    limit: number,
  ): Promise<FeaturePage | null> {
    const page = this.features.get(`${datasetId}:${recordId}`);
    if (!page) return null;
    return {
      schemaVersion: 1,
      datasetRevision: page.datasetRevision,
      recordId,
      total: page.total,
      offset,
      limit,
      items: page.items.slice(offset, offset + limit),
    };
  }

  async writeTiles(datasetId: string, recordId: string, tiles: StatisticsTile[]): Promise<void> {
    this.tiles.set(`${datasetId}:${recordId}`, tiles);
  }

  async readTiles(datasetId: string, recordId: string): Promise<StatisticsTile[]> {
    return this.tiles.get(`${datasetId}:${recordId}`) ?? [];
  }

  async stats(): Promise<StoreStats> {
    return {
      datasets: this.datasets.size,
      records: this.blocksMeta.size,
      blocks: this.blocks.size,
    };
  }
}
