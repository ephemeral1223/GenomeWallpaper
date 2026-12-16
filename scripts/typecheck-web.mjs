/**
 * Type-checks apps/web with `tsc --noEmit -p tsconfig.json`.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, '..', 'apps', 'web');
const repoRoot = join(here, '..');

function resolveTsc() {
  for (const base of [join(webRoot, 'package.json'), join(repoRoot, 'package.json')]) {
    try {
      return createRequire(base).resolve('typescript/lib/tsc.js');
    } catch {
      // not installed from this base; try the next one
    }
  }
  return null;
}

const tsc = resolveTsc();
if (tsc === null) {
  console.error('[typecheck:web] BLOCKED: typescript is not installed. Run `pnpm install` first.');
  process.exit(3);
}

const res = spawnSync(process.execPath, [tsc, '--noEmit', '-p', 'tsconfig.json'], {
  cwd: webRoot,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
