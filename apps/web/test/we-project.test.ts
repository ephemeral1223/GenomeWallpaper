import { expect, test } from 'vitest';
import { buildWeProject } from '../src/settings/we-project.ts';
import { defaultSettings } from '../src/settings/settings.ts';
import { parseWePatch, WE_KEYS } from '../src/settings/we-adapter.ts';

test('editor properties round-trip into the exact runtime defaults and offline demo', () => {
  const project = buildWeProject();
  expect(project.type).toBe('web'); expect(project.file).toBe('index.html');
  expect(Object.keys(project.general.properties)).toEqual([...WE_KEYS]);
  const patch = Object.fromEntries(Object.entries(project.general.properties).map(([key, property]) => [key, { value: property.value }]));
  const parsed = parseWePatch(defaultSettings, patch);
  expect(parsed.settings).toEqual({ ...defaultSettings, primaryColor: defaultSettings.primaryColor.toLowerCase() });
  expect(parsed.settingsIssues).toEqual([]); expect(parsed.hostIssues).toEqual([]);
});

test('the independent WE project exposes no companion connection or synchronization settings', () => {
  const project = buildWeProject();
  expect(Object.keys(project.general.properties)).not.toContain('datasource');
  expect(Object.keys(project.general.properties)).not.toContain('bridgeurl');
  const property = project.general.properties.targetfps;
  expect(property && 'options' in property && property.options.map(option => option.value)).toContain('180');
});
