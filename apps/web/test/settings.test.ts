import { describe, expect, it } from 'vitest';
import {
  applySettingsPatch, defaultSettings, effectiveTargetFps, sanitizeSettings, validateSetting,
} from '../src/settings/settings.ts';
import {
  WePropertyAdapter, parseBridgeUrl, parseGeneralFps, parseWePatch, weColorToHex,
  type WeEvent,
} from '../src/settings/we-adapter.ts';

const TOKEN = 'a'.repeat(64);
const BRIDGE = 'http://127.0.0.1:17853/v1/' + TOKEN + '/';

describe('settings contract', () => {
  it('merges only its own keys and keeps the remaining settings', () => {
    const result = applySettingsPatch(defaultSettings, { travelBpPerSecond: 240, showGenes: false });
    expect(result.issues).toEqual([]);
    expect(result.settings.travelBpPerSecond).toBe(240);
    expect(result.settings.showGenes).toBe(false);
    expect(result.settings.contextWindowBp).toBe(defaultSettings.contextWindowBp);
  });

  it('accepts zero and false as real values', () => {
    const result = applySettingsPatch(defaultSettings, { travelBpPerSecond: 0, rotationDegPerSecond: 0, autoTravel: false, uiScale: 0.75, showResistanceAnnotations: false });
    expect(result.issues).toEqual([]);
    expect(result.settings.travelBpPerSecond).toBe(0);
    expect(result.settings.rotationDegPerSecond).toBe(0);
    expect(result.settings.autoTravel).toBe(false);
    expect(result.settings.uiScale).toBe(0.75);
    expect(result.settings.showResistanceAnnotations).toBe(false);
  });

  it('falls back to the default of the offending item and reports it', () => {
    const result = applySettingsPatch({ ...defaultSettings, travelBpPerSecond: 200 }, { travelBpPerSecond: 1001, quality: 'ultra', primaryColor: 'rgb(1,2,3)' });
    expect(result.settings.travelBpPerSecond).toBe(defaultSettings.travelBpPerSecond);
    expect(result.settings.quality).toBe(defaultSettings.quality);
    expect(result.settings.primaryColor).toBe(defaultSettings.primaryColor);
    expect(result.issues.map((issue) => issue.key).sort()).toEqual(['primaryColor', 'quality', 'travelBpPerSecond']);
  });

  it('rejects non-finite numbers instead of clamping them', () => {
    const result = applySettingsPatch(defaultSettings, { contextWindowBp: Number.NaN, detailWindowBp: 12.5 });
    expect(result.settings.contextWindowBp).toBe(defaultSettings.contextWindowBp);
    expect(result.settings.detailWindowBp).toBe(defaultSettings.detailWindowBp);
    expect(result.issues).toHaveLength(2);
  });

  it('keeps en/zh-CN and maps the short zh locale', () => {
    expect(validateSetting('locale', 'zh')).toEqual({ ok: true, value: 'zh-CN' });
    expect(validateSetting('locale', 'zh-CN')).toEqual({ ok: true, value: 'zh-CN' });
    expect(validateSetting('locale', 'fr')).toEqual({ ok: false, reason: 'enum' });
  });

  it('ignores a stored object without schemaVersion and unknown keys', () => {
    expect(sanitizeSettings({ travelBpPerSecond: 99 }).settings.travelBpPerSecond).toBe(defaultSettings.travelBpPerSecond);
    const result = sanitizeSettings({ schemaVersion: 1, travelBpPerSecond: 99, unknownKey: true });
    expect(result.settings.travelBpPerSecond).toBe(99);
    expect('unknownKey' in result.settings).toBe(false);
  });

  it('caps drawing at the host fps ceiling', () => {
    expect(effectiveTargetFps(60, 30)).toBe(30);
    expect(effectiveTargetFps(15, 60)).toBe(15);
    expect(effectiveTargetFps(30, null)).toBe(30);
    expect(effectiveTargetFps(30, 0)).toBe(30);
  });
});

describe('WE adapter', () => {
  it('converts space separated 0..1 RGB and rejects out-of-range components', () => {
    expect(weColorToHex('1 1 1')).toBe('#ffffff');
    expect(weColorToHex('0.5 0 0.25')).toBe('#800040');
    expect(weColorToHex('0 0 2')).toBeNull();
    expect(weColorToHex('#70D0F0')).toBeNull();
  });

  it('accepts only the canonical loopback bridge URL', () => {
    expect(parseBridgeUrl(BRIDGE)).toBe(BRIDGE);
    expect(parseBridgeUrl('http://localhost:17853/v1/' + TOKEN + '/')).toBeNull();
    expect(parseBridgeUrl('http://127.0.0.1:80/v1/' + TOKEN + '/')).toBeNull();
    expect(parseBridgeUrl('http://127.0.0.1:17853/v1/' + TOKEN.toUpperCase() + '/')).toBeNull();
    expect(parseBridgeUrl(BRIDGE + '?x=1')).toBeNull();
  });

  it('unwraps {value} without falling back through truthiness', () => {
    const result = parseWePatch(defaultSettings, {
      travelspeed: { value: 0 },
      autotravel: { value: false },
      showgenes: { value: false },
    });
    expect(result.settingsIssues).toEqual([]);
    expect(result.settings.travelBpPerSecond).toBe(0);
    expect(result.settings.autoTravel).toBe(false);
    expect(result.settings.showGenes).toBe(false);
  });

  it('keeps unrelated settings and reports an invalid item while defaulting only that item', () => {
    const base = { ...defaultSettings, contextWindowBp: 4096, quality: 'high' as const };
    const result = parseWePatch(base, {
      contextbp: { value: 8192 },
      quality: { value: 'ultra' },
      primarycolor: { value: '0 0.5 1' },
    });
    expect(result.settings.contextWindowBp).toBe(8192);
    expect(result.settings.quality).toBe(defaultSettings.quality);
    expect(result.settings.primaryColor).toBe('#0080ff');
    expect(result.settingsIssues.map((issue) => issue.key)).toEqual(['quality']);
  });

  it('ignores legacy companion properties so saved WE settings cannot start a connection', () => {
    const result = parseWePatch(defaultSettings, {
      datasource: { value: 'bridge' },
      bridgeurl: { value: 'http://127.0.0.1:17853/v1/short/' },
    });
    expect(result.settings).toEqual(defaultSettings);
    expect(result.hostIssues).toEqual([]);
  });

  it('accepts WE string and legacy numeric refresh choices and rejects unsupported values', () => {
    for (const fps of [15,30,60,90,120,144,165,180,240]) for (const value of [fps, String(fps)]) {
      const result = parseWePatch(defaultSettings, { targetfps: { value } });
      expect(result.settingsIssues).toEqual([]);
      expect(result.settings.targetFps).toBe(fps);
    }
    for (const value of ['120Hz', '120.0', -1, 1000, '']) expect(parseWePatch(defaultSettings, { targetfps: { value } }).settingsIssues).toHaveLength(1);
  });

  it('queues every event that arrives before the app is ready and replays it in order', () => {
    const target = {} as unknown as Window;
    const adapter = new WePropertyAdapter(target);
    const listener = target.wallpaperPropertyListener;
    expect(listener).toBeTruthy();
    listener?.applyUserProperties?.({ travelspeed: { value: 0 } });
    listener?.applyGeneralProperties?.({ fps: 30 });
    listener?.setPaused?.(true);
    expect(adapter.queued()).toBe(3);
    const seen: WeEvent[] = [];
    adapter.attach((event) => seen.push(event));
    expect(seen.map((event) => event.kind)).toEqual(['properties', 'general', 'pause']);
    expect(seen[2]).toEqual({ kind: 'pause', paused: true });
    expect(adapter.queued()).toBe(0);
    adapter.dispose();
    expect(target.wallpaperPropertyListener).toBeUndefined();
  });

  it('reads the general fps envelope with or without a wrapper', () => {
    expect(parseGeneralFps({ fps: 30 })).toBe(30);
    expect(parseGeneralFps({ fps: { value: 60 } })).toBe(60);
    expect(parseGeneralFps({})).toBeNull();
    expect(parseGeneralFps({ fps: 'fast' })).toBeNull();
  });
});
