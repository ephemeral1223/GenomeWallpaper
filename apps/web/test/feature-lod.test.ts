import { expect, test } from 'vitest';
import type { Feature } from '@genome-wallpaper/core';
import { featureOverview } from '../src/hud/feature-lod.ts';

test('200k logical features are counted once, with selected multipart geometry retained', () => {
  const features = Array.from({ length: 200_000 }, (_, i) => ({ id: 'f' + i, parts: [{ start: i % 4361, end: i % 4361 + 1 }, { start: 0, end: 1 }] } as Feature));
  const lod = featureOverview(features, 4361, 'f199999');
  expect(lod.total).toBe(200_000);
  expect(lod.bins.reduce((sum, bin) => sum + bin.count, lod.withoutLocation)).toBe(200_000);
  expect(lod.bins.length).toBeLessThanOrEqual(180);
  expect(lod.features).toEqual([features[199999]]);
  expect(lod.features[0]?.parts.length).toBe(2);
});
