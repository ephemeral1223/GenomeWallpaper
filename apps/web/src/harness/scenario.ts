/**
 * Fixed reference scenario (task 05) — the one `pnpm capture:reference`
 * freezes, per `docs/tasks/05-static-hud.md` and `docs/visual-spec.md`.
 * Pure data, shared by the harness and the capture script.
 */
export interface ReferenceScenario {
  fixtureId: string;
  focusBp: number;
  detailWindowBp: number;
  contextWindowBp: number;
  camera: { kind: 'front' | 'side' | 'oblique'; angle: number };
  timeMs: number;
  seed: number;
  dpr: number;
}

/** Public test contract, interface-contracts.md §10. */
export interface TestScenario {
  fixtureId: string;
  recordId: string;
  focusBp: number;
  detailWindowBp: number;
  contextWindowBp: number;
  cameraPreset: 'front' | 'side' | 'oblique';
  cameraAngleRad: number;
  timeMs: number;
  seed: number;
  locale: 'en' | 'zh-CN';
  viewport: { width: number; height: number; deviceScaleFactor: number };
}

export const REFERENCE_SCENARIO: ReferenceScenario = {
  fixtureId: 'pbr322-j01749.1',
  focusBp: 99,
  detailWindowBp: 56,
  contextWindowBp: 2048,
  camera: { kind: 'front', angle: 0 },
  timeMs: 0,
  seed: 1701,
  dpr: 1,
};

export interface CaptureViewport {
  width: number;
  height: number;
  autoDetail: number;
  /** true for the wide (>16:9) rows. */
  wide?: boolean;
}

/** The five viewports (and auto-detail) required for the capture matrix. */
export const CAPTURE_VIEWPORTS: CaptureViewport[] = [
  { width: 1920, height: 1080, autoDetail: 56 },
  { width: 2560, height: 1440, autoDetail: 56 },
  { width: 3840, height: 2160, autoDetail: 56 },
  { width: 3440, height: 1440, autoDetail: 75, wide: true },
  { width: 5120, height: 1440, autoDetail: 112, wide: true },
];

export const CAMERA_ANGLES = [
  { kind: 'front' as const, angle: 0 },
  { kind: 'side' as const, angle: Math.PI / 2 },
  { kind: 'oblique' as const, angle: Math.PI / 4 },
];
