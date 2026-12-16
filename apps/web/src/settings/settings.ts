import type { Locale } from '../hud/i18n.ts';

/** Contract §4 settings. This is the only shape the host and the WE adapter map into. */
export interface WallpaperSettings {
  schemaVersion: 1;
  locale: 'en' | 'zh-CN';
  autoTravel: boolean;
  travelBpPerSecond: number;
  rotationDegPerSecond: number;
  detailSizing: 'auto' | 'fixed';
  detailWindowBp: number;
  contextWindowBp: number;
  targetFps: 15 | 30 | 60 | 90 | 120 | 144 | 165 | 180 | 240;
  quality: 'low' | 'medium' | 'high';
  primaryColor: string;
  labelDensity: 'low' | 'standard' | 'high';
  showGenes: boolean;
  showResistanceAnnotations: boolean;
  showRestrictionSites: boolean;
  uiScale: number;
}

export const defaultSettings: WallpaperSettings = {
  schemaVersion: 1, locale: 'en', autoTravel: true,
  travelBpPerSecond: 2, rotationDegPerSecond: 24,
  detailSizing: 'auto', detailWindowBp: 56, contextWindowBp: 2048,
  targetFps: 60, quality: 'medium', primaryColor: '#70D0F0',
  labelDensity: 'standard', showGenes: true,
  showResistanceAnnotations: true, showRestrictionSites: true, uiScale: 1,
};

export const SETTINGS_LIMITS = {
  travelMin: 0, travelMax: 1000,
  rotationMin: -90, rotationMax: 90,
  detailMin: 8, detailMax: 112,
  contextMin: 256, contextMax: 65536,
  uiScaleMin: 0.75, uiScaleMax: 1.5,
} as const;

export const TARGET_FPS_OPTIONS = [15, 30, 60, 90, 120, 144, 165, 180, 240] as const;

export const SETTINGS_KEYS = [
  'locale', 'autoTravel', 'travelBpPerSecond', 'rotationDegPerSecond',
  'detailSizing', 'detailWindowBp', 'contextWindowBp', 'targetFps', 'quality',
  'primaryColor', 'labelDensity', 'showGenes', 'showResistanceAnnotations',
  'showRestrictionSites', 'uiScale',
] as const;

export type SettingsKey = (typeof SETTINGS_KEYS)[number];
export type SettingsIssueReason = 'type' | 'range' | 'enum' | 'color';
export interface SettingsIssue { key: SettingsKey; value: unknown; reason: SettingsIssueReason }
export interface SettingsResult { settings: WallpaperSettings; issues: SettingsIssue[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Validates one value against its contract range; invalid values fall back to that item's default, never to a neighbour. */
export function validateSetting(key: SettingsKey, value: unknown): { ok: true; value: WallpaperSettings[SettingsKey] } | { ok: false; reason: SettingsIssueReason } {
  const fallback = defaultSettings[key];
  switch (key) {
    case 'locale':
      if (value === 'en' || value === 'zh-CN') return { ok: true, value };
      if (value === 'zh') return { ok: true, value: 'zh-CN' };
      return { ok: false, reason: 'enum' };
    case 'autoTravel':
    case 'showGenes':
    case 'showResistanceAnnotations':
    case 'showRestrictionSites':
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false, reason: 'type' };
    case 'travelBpPerSecond':
      return validNumber(value, SETTINGS_LIMITS.travelMin, SETTINGS_LIMITS.travelMax) ? { ok: true, value } : { ok: false, reason: typeof value === 'number' ? 'range' : 'type' };
    case 'rotationDegPerSecond':
      return validNumber(value, SETTINGS_LIMITS.rotationMin, SETTINGS_LIMITS.rotationMax) ? { ok: true, value } : { ok: false, reason: typeof value === 'number' ? 'range' : 'type' };
    case 'detailWindowBp':
      return validNumber(value, SETTINGS_LIMITS.detailMin, SETTINGS_LIMITS.detailMax) && Number.isInteger(value) ? { ok: true, value } : { ok: false, reason: typeof value === 'number' ? 'range' : 'type' };
    case 'contextWindowBp':
      return validNumber(value, SETTINGS_LIMITS.contextMin, SETTINGS_LIMITS.contextMax) && Number.isInteger(value) ? { ok: true, value } : { ok: false, reason: typeof value === 'number' ? 'range' : 'type' };
    case 'uiScale':
      return validNumber(value, SETTINGS_LIMITS.uiScaleMin, SETTINGS_LIMITS.uiScaleMax) ? { ok: true, value } : { ok: false, reason: typeof value === 'number' ? 'range' : 'type' };
    case 'detailSizing':
      return value === 'auto' || value === 'fixed' ? { ok: true, value } : { ok: false, reason: 'enum' };
    case 'targetFps':
      return typeof value === 'number' && (TARGET_FPS_OPTIONS as readonly number[]).includes(value) ? { ok: true, value } : { ok: false, reason: 'enum' };
    case 'quality':
      return value === 'low' || value === 'medium' || value === 'high' ? { ok: true, value } : { ok: false, reason: 'enum' };
    case 'labelDensity':
      return value === 'low' || value === 'standard' || value === 'high' ? { ok: true, value } : { ok: false, reason: 'enum' };
    case 'primaryColor':
      return typeof value === 'string' && HEX_COLOR.test(value) ? { ok: true, value: value.toLowerCase() } : { ok: false, reason: typeof value === 'string' ? 'color' : 'type' };
    default:
      return { ok: true, value: fallback };
  }
}

/** Per-key merge: only own keys of the patch are considered; every illegal item reports and falls back to its default. */
export function applySettingsPatch(base: WallpaperSettings, patch: unknown): SettingsResult {
  const settings: WallpaperSettings = { ...base, schemaVersion: 1 };
  const issues: SettingsIssue[] = [];
  if (!isRecord(patch)) return { settings, issues };
  for (const key of SETTINGS_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const checked = validateSetting(key, patch[key]);
    if (checked.ok) (settings as unknown as Record<string, unknown>)[key] = checked.value;
    else { issues.push({ key, value: patch[key], reason: checked.reason }); (settings as unknown as Record<string, unknown>)[key] = defaultSettings[key]; }
  }
  return { settings, issues };
}

export function sanitizeSettings(raw: unknown): SettingsResult {
  if (!isRecord(raw) || raw.schemaVersion !== 1) return { settings: { ...defaultSettings }, issues: [] };
  return applySettingsPatch(defaultSettings, raw);
}

export function hudLocale(settings: WallpaperSettings): Locale { return settings.locale === 'zh-CN' ? 'zh' : 'en'; }

/** general.fps is a host ceiling: the renderer must draw at most min(userTarget, hostCap). */
export function effectiveTargetFps(targetFps: number, hostFps: number | null | undefined): number {
  if (typeof hostFps !== 'number' || !Number.isFinite(hostFps) || hostFps <= 0) return targetFps;
  return Math.max(1, Math.min(targetFps, hostFps));
}

const PREVIEW_KEY = 'genome-wallpaper.preview-settings.v1';

/** Browser preview settings are explicit and independent from WE; a stored value is validated like any other patch. */
export function loadPreviewSettings(storage: Storage | null | undefined): SettingsResult {
  if (!storage) return { settings: { ...defaultSettings }, issues: [] };
  let raw: unknown = null;
  try { const text = storage.getItem(PREVIEW_KEY); if (text) raw = JSON.parse(text); } catch { raw = null; }
  return sanitizeSettings(raw);
}

export function savePreviewSettings(storage: Storage | null | undefined, patch: unknown): SettingsResult {
  if (!storage) return applySettingsPatch(defaultSettings, patch);
  const current = loadPreviewSettings(storage).settings;
  const result = applySettingsPatch(current, patch);
  try { storage.setItem(PREVIEW_KEY, JSON.stringify(result.settings)); } catch { /* storage may be unavailable; settings stay session-local */ }
  return result;
}

export const PREVIEW_SETTINGS_KEY = PREVIEW_KEY;
