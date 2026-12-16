/**
 * Runs the core suite with Vitest against packages/core/vitest.config.ts.
 *
 * `pool: 'threads'` (see vitest.config.ts) keeps the run independent of
 * `node --test` subprocess spawning. A missing runner is BLOCKED (exit 3),
 * never a silent pass.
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
      // pnpm links packages as junctions; ESM dependency lookup from a junction
      // path misses the virtual store, so run the runner through its real path.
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
  console.error('[test:core] BLOCKED: vitest is not installed. Run `pnpm install` first.');
  process.exit(3);
}

const res = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.config.ts'], {
  cwd: coreRoot,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
