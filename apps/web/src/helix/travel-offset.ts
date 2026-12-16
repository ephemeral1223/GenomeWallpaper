import type { ViewSnapshot } from '@genome-wallpaper/core';

/** Sub-base presentation phase only. Scientific snapshots remain integer bp. */
export class TravelOffset {
  bp = 0;
  private previous: ViewSnapshot | null = null;
  private scrollable = true;
  advance(seconds: number, speed: number, playing: boolean): void {
    if (this.scrollable && playing && seconds > 0) this.bp += seconds * speed;
  }
  bind(view: ViewSnapshot, playing: boolean): void {
    const old = this.previous;
    this.previous = view;
    this.scrollable = view.record.lengthBp > view.detail.sequence.length && (view.record.topology === 'circular'
      || view.detail.intervals[0]!.start > 0 && view.detail.intervals.at(-1)!.end < view.record.lengthBp);
    if (!old || !playing && old.state.focusBp !== view.state.focusBp || old.state.datasetRevision !== view.state.datasetRevision || old.record.id !== view.record.id
      || old.detail.sequence.length !== view.detail.sequence.length || old.state.selectedFeatureId !== view.state.selectedFeatureId
      || old.state.selectedRestrictionId !== view.state.selectedRestrictionId) { this.bp = 0; return; }
    let delta = view.state.focusBp - old.state.focusBp;
    if (view.record.topology === 'circular' && delta < -view.record.lengthBp / 2) delta += view.record.lengthBp;
    if (delta < 0 || delta > this.bp + 1.01) this.bp = 0;
    else this.bp = Math.max(0, this.bp - delta);
    if (!this.scrollable) this.bp = 0;
  }
  reset(): void { this.bp = 0; }
}
