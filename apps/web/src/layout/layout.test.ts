import { test } from 'vitest';
import assert from 'node:assert/strict';
import { computeLayout } from './layout.ts';

function near(actual: number, expected: number, tol = 0.01): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `expected ${actual} to be within ${tol} of ${expected}`,
  );
}

test('1920x1080: s=1, no offset, MAIN at (409,215,1474,414)', () => {
  const l = computeLayout({ width: 1920, height: 1080 });
  assert.equal(l.s, 1);
  assert.equal(l.originX, 0);
  assert.equal(l.originY, 0);
  assert.equal(l.E, 0);
  assert.equal(l.wide, false);
  const m = l.regions.MAIN;
  near(m.x, 409);
  near(m.y, 215);
  near(m.width, 1474);
  near(m.height, 414);
});

test('2560x1440: s=4/3, E=0, MAIN at (545.333,286.667,1965.333,552)', () => {
  const l = computeLayout({ width: 2560, height: 1440 });
  near(l.s, 4 / 3);
  assert.equal(l.E, 0);
  const m = l.regions.MAIN;
  near(m.x, 545.333);
  near(m.y, 286.667);
  near(m.width, 1965.333);
  near(m.height, 552);
});

test('3840x2160: s=2, MAIN at (818,430,2948,828)', () => {
  const l = computeLayout({ width: 3840, height: 2160 });
  near(l.s, 2);
  const m = l.regions.MAIN;
  near(m.x, 818);
  near(m.y, 430);
  near(m.width, 2948);
  near(m.height, 828);
});

test('3440x1440 (wide): s=4/3, E=660, MAIN at (545.333,286.667,2845.333,552)', () => {
  const l = computeLayout({ width: 3440, height: 1440 });
  near(l.s, 4 / 3);
  near(l.E, 660);
  assert.equal(l.wide, true);
  const m = l.regions.MAIN;
  near(m.x, 545.333);
  near(m.y, 286.667);
  near(m.width, 2845.333);
  near(m.height, 552);
  // LOWER_DETAIL keeps x=1158 and grows by E.
  const ld = l.regions.LOWER_DETAIL;
  near(ld.x, 1158 * (4 / 3));
  near(ld.width, (725 + 660) * (4 / 3));
});

test('5120x1440 (wide): s=4/3, E=1920, MAIN width 4525.333', () => {
  const l = computeLayout({ width: 5120, height: 1440 });
  near(l.s, 4 / 3);
  near(l.E, 1920);
  const m = l.regions.MAIN;
  near(m.x, 545.333);
  near(m.width, 4525.333);
  near(m.height, 552);
});

test('1280x1024 (narrow contain): s=2/3, origin (0,152), MAIN at (272.667,295.333,982.667,276)', () => {
  const l = computeLayout({ width: 1280, height: 1024 });
  near(l.s, 2 / 3);
  near(l.originX, 0);
  near(l.originY, 152);
  const m = l.regions.MAIN;
  near(m.x, 272.667);
  near(m.y, 295.333);
  near(m.width, 982.667);
  near(m.height, 276);
});
