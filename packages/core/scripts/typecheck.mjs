/**
 * Type-checks packages/core with `tsc --noEmit -p tsconfig.json`.
 *
 * `typescript` is a normal dev dependency: `pnpm install` then this script.
 * A missing compiler is reported as BLOCKED (exit 3), never as a pass.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = join(here, '..');
const repoRoot = join(coreRoot, '..', '..');

function resolveTsc() {
  for (const base of [join(coreRoot, 'package.json'), join(repoRoot, 'package.json')]) {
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
  console.error('[typecheck] BLOCKED: typescript is not installed. Run `pnpm install` first.');
  process.exit(3);
}

const res = spawnSync(process.execPath, [tsc, '--noEmit', '-p', 'tsconfig.json'], {
  cwd: coreRoot,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
