import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Vite dev/preview for the web UI (task 05 static HUD). Alias the core package
// to source, matching vitest's resolver, so worker/coordinator import
// @genome-wallpaper/core without a build step in dev.
export default defineConfig({
  resolve: {
    alias: {
      '@genome-wallpaper/core': path.resolve(
        here,
        '../../packages/core/src/index.ts',
      ),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
