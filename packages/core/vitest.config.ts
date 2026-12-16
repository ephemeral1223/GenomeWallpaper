/**
 * Vitest configuration for the pure science layer.
 *
 * Deliberately a plain object with no import from 'vitest/config': the core
 * package stays loadable without a local node_modules present.
 * pool 'threads' keeps the suite runnable where spawning child processes is
 * blocked; fileParallelism false keeps output order stable for evidence.
 */
export default {
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    pool: 'threads',
    fileParallelism: false,
  },
};
