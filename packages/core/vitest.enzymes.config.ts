/**
 * Vitest configuration for the restriction-enzyme subset (task 03).
 *
 * Mirrors the import/core configs but scopes discovery to the restriction
 * tests so `pnpm test:enzymes` is a focused run.
 */
export default {
  test: {
    include: ['test/restriction/**/*.test.ts'],
    environment: 'node',
    pool: 'threads',
    fileParallelism: false,
  },
};
