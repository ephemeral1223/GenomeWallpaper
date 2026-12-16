import { IndexedDBStore, type IndexedDBStoreOptions } from './indexed-db.ts';
import { InMemoryStore } from './in-memory.ts';
import type { Store } from './types.ts';

/** Select storage once. A later failed commit must never masquerade as a saved import. */
export class WeLocalStore implements Store {
  readonly name = 'we-local';
  private readonly backend: Promise<Store>;
  constructor(onMode: (persistent: boolean) => void, options: IndexedDBStoreOptions = {}) {
    const persistent = new IndexedDBStore({ dbName: 'genome-wallpaper-we', ...options });
    this.backend = persistent.stats().then(() => { onMode(true); return persistent; }).catch(() => {
      onMode(false);
      return new InMemoryStore();
    });
  }
  commitDataset = (...args: Parameters<Store['commitDataset']>) => this.backend.then(s => s.commitDataset(...args));
  readDataset = (...args: Parameters<Store['readDataset']>) => this.backend.then(s => s.readDataset(...args));
  readActiveDataset = () => this.backend.then(s => s.readActiveDataset());
  readBlock = (...args: Parameters<Store['readBlock']>) => this.backend.then(s => s.readBlock(...args));
  readBlocks = (...args: Parameters<Store['readBlocks']>) => this.backend.then(s => s.readBlocks(...args));
  readBlocksMeta = (...args: Parameters<Store['readBlocksMeta']>) => this.backend.then(s => s.readBlocksMeta(...args));
  readFeatures = (...args: Parameters<Store['readFeatures']>) => this.backend.then(s => s.readFeatures(...args));
  writeTiles = (...args: Parameters<Store['writeTiles']>) => this.backend.then(s => s.writeTiles(...args));
  readTiles = (...args: Parameters<Store['readTiles']>) => this.backend.then(s => s.readTiles(...args));
  stats = () => this.backend.then(s => s.stats());
}
