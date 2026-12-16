// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { WeLocalStore } from '../src/store/we-local.ts';
import { IndexedDBStore } from '../src/store/indexed-db.ts';
import type { CommitDataset } from '../src/store/types.ts';

test('unavailable WE storage is explicitly session-only and does not break the demo', async () => {
  const modes: boolean[] = [];
  const store = new WeLocalStore(mode => modes.push(mode), { factory: null });
  expect(await store.readActiveDataset()).toBeNull();
  expect(await store.stats()).toEqual({ datasets: 0, records: 0, blocks: 0 });
  expect(modes).toEqual([false]);
});

test('a late quota failure is reported and never switches a persistent store to session mode', async () => {
  const modes: boolean[] = [];
  const store = new WeLocalStore(mode => modes.push(mode), { factory: new IDBFactory(), dbName: 'we-quota' });
  await store.stats();
  const mock = vi.spyOn(IndexedDBStore.prototype, 'commitDataset').mockRejectedValue(new Error('QuotaExceededError'));
  try {
    await expect(store.commitDataset({} as CommitDataset)).rejects.toThrow('QuotaExceededError');
    expect(modes).toEqual([true]);
    expect(await store.readActiveDataset()).toBeNull();
  } finally { mock.mockRestore(); }
});
