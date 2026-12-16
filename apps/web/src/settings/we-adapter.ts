import {
  applySettingsPatch, defaultSettings, validateSetting,
  type SettingsIssue, type SettingsKey, type SettingsResult, type WallpaperSettings,
} from './settings.ts';

export const WE_SETTING_KEYS: Record<string, SettingsKey> = {
  locale: 'locale',
  autotravel: 'autoTravel',
  travelspeed: 'travelBpPerSecond',
  rotationspeed: 'rotationDegPerSecond',
  detailsizing: 'detailSizing',
  detailbp: 'detailWindowBp',
  contextbp: 'contextWindowBp',
  targetfps: 'targetFps',
  quality: 'quality',
  primarycolor: 'primaryColor',
  labeldensity: 'labelDensity',
  showgenes: 'showGenes',
  showresistance: 'showResistanceAnnotations',
  showrestriction: 'showRestrictionSites',
  uiscale: 'uiScale',
};

/** The contract fixes this key list; the adapter owns it and core never sees these names. */
export const WE_KEYS = [
  'locale', 'autotravel', 'travelspeed', 'rotationspeed',
  'detailsizing', 'detailbp', 'contextbp', 'targetfps', 'quality', 'primarycolor',
  'labeldensity', 'showgenes', 'showresistance', 'showrestriction', 'uiscale',
] as const;

export type WeIssueReason = 'type' | 'range' | 'enum' | 'color' | 'url';
export interface WeIssue { key: string; value: unknown; reason: WeIssueReason }

export interface WePatchResult { settings: WallpaperSettings; settingsIssues: SettingsIssue[]; hostIssues: WeIssue[] }

/** Only the canonical literal form is accepted; localhost, credentials, query, fragment and encoded variants are rejected. */
export const BRIDGE_URL_PATTERN = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/v1\/([0-9a-f]{64})\/$/;

export function parseBridgeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = BRIDGE_URL_PATTERN.exec(value);
  if (!match) return null;
  const port = Number(match[1]);
  return port >= 1024 && port <= 65535 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** WE sends '#RRGGBB' as three space-separated 0..1 components; a public hex is never assumed. */
export function weColorToHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  const channels = parts.map((part) => Number(part));
  if (channels.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 1)) return null;
  return '#' + channels.map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
}

/** Unwraps the WE property envelope once; a bare value or nested envelope is not accepted. */
function unwrap(entry: unknown): { ok: true; value: unknown } | { ok: false } {
  if (!isRecord(entry)) return { ok: false };
  if (!Object.prototype.hasOwnProperty.call(entry, 'value')) return { ok: false };
  return { ok: true, value: entry.value };
}

export function parseWePatch(base: WallpaperSettings, patch: unknown): WePatchResult {
  if (!isRecord(patch)) {
    return { settings: { ...base }, settingsIssues: [], hostIssues: [] };
  }
  const mapped: Record<string, unknown> = {};
  const hostIssues: WeIssue[] = [];
  for (const key of Object.keys(patch)) {
    if (!(WE_KEYS as readonly string[]).includes(key)) continue;
    const settingKey = WE_SETTING_KEYS[key];
    if (!settingKey) continue;
    const entry = unwrap(patch[key]);
    if (!entry.ok) { hostIssues.push({ key, value: patch[key], reason: 'type' }); continue; }
    if (settingKey === 'primaryColor') {
      const hex = weColorToHex(entry.value);
      if (hex) mapped.primaryColor = hex;
      else hostIssues.push({ key, value: entry.value, reason: 'color' });
      continue;
    }
    // WE combo values are strings; older projects may still send numbers.
    if (settingKey === 'targetFps' && typeof entry.value === 'string' && /^\d+$/.test(entry.value)) {
      mapped.targetFps = Number(entry.value); continue;
    }
    mapped[settingKey] = entry.value;
  }
  const applied = applySettingsPatch(base, mapped);
  return { settings: applied.settings, settingsIssues: applied.issues, hostIssues };
}

/** Only used by tests/diagnostics to prove item-level fallback semantics. */
export function weSettingDefault(key: SettingsKey): unknown { return defaultSettings[key]; }

export function validateWeSetting(key: SettingsKey, value: unknown) { return validateSetting(key, value); }

export type WeEvent =
  | { kind: 'properties'; patch: unknown }
  | { kind: 'general'; patch: unknown }
  | { kind: 'pause'; paused: boolean };

export type WeDispatch = (event: WeEvent) => void;

/**
 * Registers window.wallpaperPropertyListener immediately (contract §4) and queues every event that arrives
 * before the application is ready. Queued events are replayed once in arrival order and merged on top of each other.
 */
export class WePropertyAdapter {
  private dispatch: WeDispatch | null = null;
  private readonly early: WeEvent[] = [];
  private installed = false;

  constructor(private readonly target: Window = window) {
    this.install();
  }

  install(): void {
    if (this.installed) return;
    const deliver = (event: WeEvent) => this.deliver(event);
    this.target.wallpaperPropertyListener = {
      applyUserProperties: (patch: unknown) => deliver({ kind: 'properties', patch }),
      applyGeneralProperties: (patch: unknown) => deliver({ kind: 'general', patch }),
      setPaused: (paused: boolean) => deliver({ kind: 'pause', paused: paused === true }),
    };
    this.installed = true;
  }

  /** Hands over the single central adapter entry point; replays queued events synchronously. */
  attach(dispatch: WeDispatch): void {
    this.dispatch = dispatch;
    for (const event of this.early.splice(0)) dispatch(event);
  }

  queued(): number { return this.early.length; }

  private deliver(event: WeEvent): void {
    if (this.dispatch) this.dispatch(event);
    else this.early.push(event);
  }

  dispose(): void {
    if (this.installed && this.target.wallpaperPropertyListener) delete this.target.wallpaperPropertyListener;
    this.installed = false;
    this.dispatch = null;
    this.early.length = 0;
  }
}

/** general.fps arrives as {fps:number} (optionally wrapped); anything else is ignored as a host ceiling. */
export function parseGeneralFps(patch: unknown): number | null {
  if (!isRecord(patch)) return null;
  const raw = Object.prototype.hasOwnProperty.call(patch, 'fps') ? patch.fps : patch;
  const entry = unwrap(raw);
  const value = entry.ok ? entry.value : raw;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

declare global {
  interface Window {
    wallpaperPropertyListener?: {
      applyUserProperties?: (patch: unknown) => void;
      applyGeneralProperties?: (patch: unknown) => void;
      setPaused?: (paused: boolean) => void;
    };
  }
}
