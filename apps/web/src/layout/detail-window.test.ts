import { test } from 'vitest';
import assert from 'node:assert/strict';
import { autoDetailWindowBp, detailWindowBpFor, DETAIL_MAX_BP } from './detail-window.ts';
import { computeLayout } from './layout.ts';

const at = (width: number, height: number) => computeLayout({ width, height });

test('auto detail window follows the contract table', () => {
  // docs/visual-spec.md §2.5: 16:9 is 56 bp; ultrawide shows more real bases.
  assert.equal(autoDetailWindowBp(1920, 1080), 56);
  assert.equal(autoDetailWindowBp(2560, 1440), 56);
  assert.equal(autoDetailWindowBp(3840, 2160), 56);
  assert.equal(autoDetailWindowBp(3440, 1440), 75);
  assert.equal(autoDetailWindowBp(5120, 1440), 112);
  // Narrower than 16:9 shows fewer bases, not a squeezed 56-rung molecule.
  assert.equal(autoDetailWindowBp(1280, 1024), 39);
});

test('auto detail window never leaves 8..112', () => {
  // portrait-ish viewports fall to the floor rather than squeezing a molecule
  assert.equal(autoDetailWindowBp(800, 3840), 8);
  assert.equal(autoDetailWindowBp(12000, 1080), DETAIL_MAX_BP);
});

test('an explicit value wins over auto and is clamped to the record', () => {
  const wide = at(5120, 1440);
  assert.equal(detailWindowBpFor(wide, { explicitBp: 56 }), 56);
  assert.equal(detailWindowBpFor(at(1920, 1080), { explicitBp: 500 }), DETAIL_MAX_BP);
  assert.equal(detailWindowBpFor(at(1920, 1080), { explicitBp: 3 }), 8);
  assert.equal(detailWindowBpFor(at(5120, 1440), { explicitBp: 112, recordLengthBp: 90 }), 90);
  assert.equal(detailWindowBpFor(at(1920, 1080), { explicitBp: 56, recordLengthBp: 5 }), 5);
});

test('fixed sizing uses the setting and still clamps to the record', () => {
  assert.equal(detailWindowBpFor(at(5120, 1440), { mode: 'fixed', fixedBp: 30 }), 30);
  assert.equal(detailWindowBpFor(at(1920, 1080), { mode: 'fixed', fixedBp: 30, recordLengthBp: 20 }), 20);
  // auto would give 75 here, the fixed setting must not be overridden by layout
  assert.equal(detailWindowBpFor(at(3440, 1440), { mode: 'fixed', fixedBp: 56 }), 56);
});
