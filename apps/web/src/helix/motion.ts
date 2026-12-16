import type { Topology } from '@genome-wallpaper/core';

/** One monotonic clock, independent camera / travel / decoration channels. */
export class MotionClock {
  angleRad = 0;
  styleTimeMs = 0;
  rotationDegPerSecond = 24;
  travelBpPerSecond = 12;
  rotating = true;
  travelling = true;
  readonly pauseReasons = new Set<string>();
  private previous: number | null = null;
  private fraction = 0;
  reset(angleRad = 0, timeMs = 0): void { this.angleRad = angleRad; this.styleTimeMs = timeMs; this.previous = null; this.fraction = 0; }
  pause(reason: string, paused: boolean): void { if (paused) this.pauseReasons.add(reason); else this.pauseReasons.delete(reason); this.previous = null; }
  tick(now: number): number {
    if (this.pauseReasons.size) { this.previous = null; return 0; }
    const delta = this.previous === null ? 0 : Math.max(0, (now - this.previous) / 1000);
    this.previous = now;
    if (this.rotating) this.angleRad += delta * this.rotationDegPerSecond * Math.PI / 180;
    this.styleTimeMs += delta * 1000;
    if (!this.travelling) return 0;
    this.fraction += delta * this.travelBpPerSecond;
    const steps = Math.floor(this.fraction + 1e-9);
    this.fraction -= steps;
    return steps;
  }
}
export function travelFocus(focus: number, steps: number, length: number, topology: Topology): { focusBp: number; stopped: boolean } {
  if (topology === 'circular') return { focusBp: (focus + steps) % length, stopped: false };
  return { focusBp: Math.min(length - 1, focus + steps), stopped: focus + steps >= length - 1 };
}
