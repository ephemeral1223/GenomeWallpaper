// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { DEMO_GENBANK } from '../src/data/demo-genbank.ts';
import { buildHudModel } from '../src/data/hud-model.ts';
import { REFERENCE_SCENARIO } from '../src/harness/scenario.ts';
import { computeLayout, renderHud } from '../src/hud/render-hud.ts';
import { uiFromModel } from '../src/hud/ui-state.ts';

test('successive scientific commits retain connected modal, focus, settings and scroll', () => {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const layout = computeLayout({ width: 1920, height: 1080 });
  const draw = (focusBp: number, locale: 'en' | 'zh' = 'en') => {
    const model = buildHudModel(DEMO_GENBANK, { ...REFERENCE_SCENARIO, focusBp });
    renderHud(root, { model, layout, locale, ui: { ...uiFromModel(model), consoleOpen: true, playing: true } });
  };
  draw(99);
  const dialog = root.querySelector<HTMLElement>('.hud-console')!;
  dialog.hidden = false; dialog.scrollTop = 320;
  const editor = root.querySelector<HTMLInputElement>('[data-control="focus"]')!;
  const quality = root.querySelector('[data-setting="quality"]');
  const dashboard = root.querySelector('[data-control="console-open"]');
  const tick = root.querySelector('[data-ruler-tick="101"]');
  editor.focus(); editor.value = '1234';
  const removals: Node[] = [];
  const observer = new MutationObserver(records => records.forEach(record => removals.push(...record.removedNodes)));
  observer.observe(root, { childList: true, subtree: true });
  draw(100); draw(102); draw(104, 'zh');
  const records = observer.takeRecords(); observer.disconnect();
  records.forEach(record => removals.push(...record.removedNodes));
  expect(root.querySelector('.hud-console')).toBe(dialog);
  expect(dialog.hidden).toBe(false);
  expect(dialog.scrollTop).toBe(320);
  expect(root.querySelector('[data-setting="quality"]')).toBe(quality);
  expect(root.querySelector('[data-control="console-open"]')).toBe(dashboard);
  expect(root.querySelector('[data-ruler-tick="101"]')).toBe(tick);
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe('1234');
  expect(removals).not.toContain(dialog);
  expect(root.querySelector('.main-title__focus')?.textContent).toContain('105');
  expect(dashboard?.textContent).toBe('仪表盘');
  expect(root.querySelectorAll('.header button')).toHaveLength(2);
  expect(root.querySelector('.scene [data-motion]')).toBeNull();
  expect(dialog.querySelectorAll('[data-motion]')).toHaveLength(5);
});
