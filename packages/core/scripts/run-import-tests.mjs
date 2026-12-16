/**
 * Runs the import-adapter suite (task 02) with Vitest against
 * `packages/core/vitest.import.config.ts`. `pool: 'threads'` keeps the run
 * independent of `node --test` subprocess spawning. A missing runner is
 * BLOCKED (exit 3), never a silent pass.
 */
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = join(here, '..');
const repoRoot = join(coreRoot, '..', '..');

function resolveVitest() {
  for (const base of [join(coreRoot, 'package.json'), join(repoRoot, 'package.json')]) {
    try {
      const requireFrom = createRequire(base);
      const pkgPath = realpathSync(requireFrom.resolve('vitest/package.json'));
      return join(dirname(pkgPath), 'vitest.mjs');
    } catch {
      // not installed from this base; try the next one
    }
  }
  return null;
}

const vitest = resolveVitest();
if (vitest === null) {
  console.error('[test:import] BLOCKED: vitest is not installed. Run `pnpm install` first.');
  process.exit(3);
}

const res = spawnSync(
  process.execPath,
  [vitest, 'run', '--config', 'vitest.import.config.ts'],
  { cwd: coreRoot, stdio: 'inherit' },
);
process.exit(res.status ?? 1);
