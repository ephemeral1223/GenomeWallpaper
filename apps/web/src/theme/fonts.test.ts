import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fontAssets } from './tokens.ts';

/**
 * Offline font gate (T05-03): the wallpaper must ship real woff2 binaries, not
 * just @font-face declarations. This test fails if an asset is missing, empty,
 * not WOFF2, or not actually referenced by theme.css — the three ways the
 * "fonts are bundled" claim can silently rot.
 */
const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, '..', '..');
const fontsDir = join(webRoot, 'public', 'fonts');
const css = readFileSync(join(webRoot, 'src', 'theme', 'theme.css'), 'utf8');

test('every declared font asset ships as a real WOFF2 binary', () => {
  assert.equal(fontAssets.length, 8, 'expected 8 font assets (3+3+2)');
  for (const asset of fontAssets) {
    const path = join(fontsDir, asset.file + '.woff2');
    assert.ok(existsSync(path), `missing font binary: ${path}`);
    const size = statSync(path).size;
    assert.ok(size > 4096, `${asset.file}.woff2 is only ${size} bytes`);
    const head = readFileSync(path).subarray(0, 4).toString('latin1');
    assert.equal(head, 'wOF2', `${asset.file}.woff2 is not a WOFF2 file`);
  }
});

test('theme.css references every bundled file and no missing one', () => {
  for (const asset of fontAssets) {
    assert.ok(
      css.includes(`url('/fonts/${asset.file}.woff2')`),
      `theme.css has no @font-face for ${asset.file}.woff2`,
    );
  }
  for (const ref of css.matchAll(/url\('\/fonts\/([^']+)'\)/g)) {
    const name = ref[1]!;
    assert.ok(
      existsSync(join(fontsDir, name)),
      `theme.css references /fonts/${name} but it does not exist`,
    );
  }
});

test('CJK body font ships a Han-capable file plus a Latin subset', () => {
  const cjk = statSync(join(fontsDir, 'NotoSansSC-Regular.woff2')).size;
  const latin = statSync(join(fontsDir, 'NotoSansSC-Regular-latin.woff2')).size;
  assert.ok(cjk > 500_000, `CJK subset suspiciously small: ${cjk} bytes`);
  assert.ok(latin > 4_096, `Latin subset suspiciously small: ${latin} bytes`);
  assert.match(css, /unicode-range: U\+0000-024F/, 'Latin subset must declare unicode-range');
});

test('OFL licences ship beside the binaries', () => {
  for (const name of [
    'LICENSE-Rajdhani-OFL.txt',
    'LICENSE-IBMPlexMono-OFL.txt',
    'LICENSE-NotoSansSC-OFL.txt',
  ]) {
    assert.ok(existsSync(join(fontsDir, name)), `missing licence: ${name}`);
  }
});
