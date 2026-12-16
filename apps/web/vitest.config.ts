/**
 * Vitest configuration for the web/worker layer.
 *
 * Pure-object config (no import from 'vitest/config') so the package stays
 * loadable without a local node_modules. Runs in node for protocol/scheduler/
 *coordinator tests; real browser Worker/IndexedDB tests are gated behind a
 * browser harness (NOT_TESTED in headless environments).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default {
  resolve: {
    alias: {
      '@genome-wallpaper/core': path.resolve(here, '../../packages/core/src/index.ts'),
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    pool: 'threads',
    fileParallelism: false,
  },
};
