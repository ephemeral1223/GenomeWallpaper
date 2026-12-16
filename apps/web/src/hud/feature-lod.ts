import type { Feature } from '@genome-wallpaper/core';

/** Dense overviews count feature starts; selected features retain exact parts. */
export function featureOverview(features: readonly Feature[], lengthBp: number, selectedId: string | null = null, binCount = 180) {
  if (features.length <= 512) return { features, bins: [] as Array<{ start: number; end: number; count: number }>, total: features.length, withoutLocation: 0 };
  const counts = new Uint32Array(binCount);
  let withoutLocation = 0;
  for (const feature of features) {
    let start = Infinity;
    for (const part of feature.parts) if (part.end > part.start) start = Math.min(start, part.start);
    if (!Number.isFinite(start)) { withoutLocation++; continue; }
    counts[Math.min(binCount - 1, Math.max(0, Math.floor(start / lengthBp * binCount)))]!++;
  }
  return {
    features: features.filter(feature => feature.id === selectedId),
    bins: Array.from(counts, (count, index) => ({ start: index * lengthBp / binCount, end: (index + 1) * lengthBp / binCount, count })).filter(bin => bin.count > 0),
    total: features.length, withoutLocation,
  };
}
