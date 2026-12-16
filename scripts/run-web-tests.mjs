/**
 * Runs the web/worker layer suite with Vitest against apps/web/vitest.config.ts.
 *
 * Pure-object config (see apps/web/vitest.config.ts) uses `pool: 'threads'` so
 * the run does not depend on node subprocess spawning. A missing runner is
 * BLOCKED (exit 3), never a silent pass.
 */
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, '..', 'apps', 'web');
const repoRoot = join(here, '..');

function resolveVitest() {
  for (const base of [join(webRoot, 'package.json'), join(repoRoot, 'package.json')]) {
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
  console.error('[test:web] BLOCKED: vitest is not installed. Run `pnpm install` first.');
  process.exit(3);
}

const res = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.config.ts'], {
  cwd: webRoot,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
