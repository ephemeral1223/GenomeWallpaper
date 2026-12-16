import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'theme.css'), 'utf8');

test('every font size flows through a --fz token scaled by --s and --ui', () => {
  assert.equal(/font-size:\s*calc\(\d+px \* var\(--s\)\)/.test(css), false);
  assert.ok(css.includes('--fs: calc(var(--s) * var(--ui));'));
  assert.ok(css.includes('--ui: 1;'));
  const tokens = [...css.matchAll(/--fz-(\d+): calc\(\d+px \* var\(--fs\)\);/g)].map((m) => Number(m[1]));
  assert.deepEqual(tokens, [7, 8, 9, 10, 11, 12, 13, 15, 16, 23, 34]);
});

test('Chinese HUD text has a 12 px floor, including compact lower-right captions', () => {
  const zh = css.slice(css.indexOf(".hud[data-locale='zh'] {"));
  assert.ok(zh.length > 0);
  for (const size of [7, 8, 9, 10, 11]) {
    assert.ok(
      zh.includes(`--fz-${size}: max(calc(${size}px * var(--fs)), calc(12px * var(--s)));`),
      `missing 12px floor for ${size}px`,
    );
  }
  assert.equal(/--fz-\d+:\s*max\([^;]+calc\(14px \* var\(--s\)\)/.test(css), false);
  assert.ok(css.includes('.lower-detail .panel__right { font-size:var(--fz-8)'));
});
