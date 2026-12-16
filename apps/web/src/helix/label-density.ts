export type LabelDensity = 'low' | 'standard' | 'high';

/** Collision width multiplier: denser settings reserve less space per label. */
export function labelDensityWidth(density: LabelDensity): number {
  return density === 'low' ? 1.35 : density === 'high' ? 0.72 : 1;
}

/** Low density drops the per-base reference letters (priority 5); terminals, features and selection stay. */
export function allowsPriorityAtDensity(priority: number, density: LabelDensity): boolean {
  return density !== 'low' || priority < 5;
}
