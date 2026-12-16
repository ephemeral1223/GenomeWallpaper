/**
 * Vitest configuration for the import test subset (task 02).
 *
 * Mirrors vitest.config.ts but scopes discovery to the import adapter tests so
 * `pnpm test:import` is a focused run distinct from `pnpm test:core`.
 */
export default {
  test: {
    include: ['test/import/**/*.test.ts'],
    environment: 'node',
    pool: 'threads',
    fileParallelism: false,
  },
};
