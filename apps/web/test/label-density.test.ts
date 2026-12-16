import { test } from 'vitest';
import assert from 'node:assert/strict';
import { allowsPriorityAtDensity, labelDensityWidth } from '../src/helix/label-density.ts';

test('label density reserves less collision width as density rises', () => {
  assert.ok(labelDensityWidth('low') > labelDensityWidth('standard'));
  assert.ok(labelDensityWidth('standard') > labelDensityWidth('high'));
  assert.equal(labelDensityWidth('standard'), 1);
});

test('low density drops per-base reference letters but keeps selected and structural labels', () => {
  assert.equal(allowsPriorityAtDensity(5, 'low'), false);
  assert.equal(allowsPriorityAtDensity(3, 'low'), true);
  assert.equal(allowsPriorityAtDensity(0, 'low'), true);
  for (const priority of [0, 3, 5]) {
    assert.equal(allowsPriorityAtDensity(priority, 'standard'), true);
    assert.equal(allowsPriorityAtDensity(priority, 'high'), true);
  }
});
