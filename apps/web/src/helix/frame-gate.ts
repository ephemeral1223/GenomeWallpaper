/** Retain the fractional refresh phase, drawing once per callback without catch-up bursts. */
export class FrameGate {
  private due: number | null = null;
  private interval = 1000 / 60;

  setFps(fps: number): void {
    if (!Number.isFinite(fps) || fps <= 0) return;
    const interval = 1000 / Math.max(1, fps);
    if (interval !== this.interval) { this.interval = interval; this.reset(); }
  }

  reset(): void { this.due = null; }

  consume(now: number): boolean {
    if (!Number.isFinite(now)) return false;
    if (this.due === null) this.due = now;
    // Only a floating-point tolerance: early callbacks must not raise the cap.
    if (now + 0.001 < this.due) return false;
    const periods = Math.max(1, Math.floor((now - this.due + 0.001) / this.interval) + 1);
    this.due += periods * this.interval;
    return true;
  }
}
