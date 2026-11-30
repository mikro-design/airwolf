// Frequency-mask trigger: a piecewise-linear limit in display dBFS over
// frequency. The receiver compares every FFT window (the windows the peak
// detector draws) against it and records IQ around each one that rises above.
import type { RadioConfig } from './types';

export type MaskConfig = NonNullable<RadioConfig['mask']>;

export const MAX_MASK_POINTS = 1024;
export const MAX_MARGIN_MS = 250;

/** A flat limit across [lowMHz, highMHz]. */
export function flatMask(lowMHz: number, highMHz: number, levelDb: number): [number, number][] {
  const low = Math.round(lowMHz * 1e6),
    high = Math.round(highMHz * 1e6);
  if (!(high > low)) throw new Error('A mask needs a frequency span');
  return [
    [low, levelDb],
    [high, levelDb],
  ];
}

/**
 * A mask learned from a held trace (display bins at hardware LO loMHz over
 * rateMHz): the highest level near each frequency plus a margin. Each point
 * covers a segment of bins and takes the maximum of it and its neighbours,
 * so the straight lines between points never dip below a held peak.
 */
export function learnedMask(
  held: readonly number[],
  loMHz: number,
  rateMHz: number,
  marginDb: number,
  segments = 512,
): [number, number][] {
  const n = held.length;
  if (n < 2) throw new Error('Hold a trace first: turn on Max hold and let it fill');
  if (!held.every(Number.isFinite)) throw new Error('The held trace is incomplete');
  const count = Math.max(2, Math.min(segments, n, MAX_MASK_POINTS));
  const width = n / count;
  const top: number[] = [];
  for (let s = 0; s < count; s++) {
    let max = -Infinity;
    for (let i = Math.floor(s * width); i < Math.min(n, Math.ceil((s + 1) * width)); i++)
      max = Math.max(max, held[i]);
    top.push(max);
  }
  const points: [number, number][] = [];
  for (let s = 0; s < count; s++) {
    const level = Math.max(top[s], top[s - 1] ?? -Infinity, top[s + 1] ?? -Infinity) + marginDb;
    // The first and last points sit on the band edges; the rest at segment centres.
    const bin = s === 0 ? 0 : s === count - 1 ? n - 1 : (s + 0.5) * width - 0.5;
    const hz = Math.round((loMHz + (bin / n - 0.5) * rateMHz) * 1e6);
    if (points.length && hz <= points[points.length - 1][0]) continue;
    points.push([hz, Math.max(-200, Math.min(50, Math.ceil(level * 100) / 100))]);
  }
  return points;
}

/** The mask level at a frequency, or null outside its span. */
export function maskLevel(points: readonly [number, number][], mhz: number): number | null {
  const hz = mhz * 1e6;
  if (points.length < 2 || hz < points[0][0] || hz > points[points.length - 1][0]) return null;
  let i = 1;
  while (i < points.length - 1 && points[i][0] < hz) i++;
  const [a, da] = points[i - 1],
    [b, db] = points[i];
  return da + ((db - da) * (hz - a)) / (b - a);
}
