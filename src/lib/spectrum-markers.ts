// Spectrum markers: frequencies the user pins on the trace, read out live.
// Bin i of an n-bin FFT-shifted spectrum sits at lo + (i / n - 0.5) * rate,
// the same mapping the plot uses to draw the trace.

export interface SpectrumMarker {
  id: number;
  /** Absolute frequency (MHz); a marker stays put when the receiver retunes. */
  frequency: number;
}

export interface MarkerReadout {
  id: number;
  frequency: number;
  /** dBFS at the marker's bin; null when the marker is outside the sampled band. */
  level: number | null;
  /** Max-hold level at the same bin, when max hold is on. */
  held: number | null;
  /** Min-hold and average-trace levels at the same bin, when those traces are on. */
  min: number | null;
  average: number | null;
  /** Relative to M1 (the first marker); null for M1 itself or when either is off-band. */
  deltaKHz: number | null;
  deltaDb: number | null;
}

export const maxMarkers = 4;

export function binFrequency(i: number, n: number, lo: number, rate: number) {
  return lo + (i / n - 0.5) * rate;
}

/** The bin nearest a frequency, or -1 outside the sampled band. */
export function frequencyBin(frequency: number, n: number, lo: number, rate: number) {
  const i = Math.round(((frequency - lo) / rate + 0.5) * n);
  return i < 0 || i >= n ? -1 : i;
}

/** The highest bin within `radius` bins of i: a click lands on the peak it meant. */
export function snapToPeak(values: readonly number[], i: number, radius: number) {
  let best = i;
  for (let k = Math.max(0, i - radius); k <= Math.min(values.length - 1, i + radius); k++)
    if (values[k] > values[best]) best = k;
  return best;
}

/**
 * Local maxima between bins first and last (inclusive), strongest first. A
 * peak must stand `prominenceDb` above the lowest point between it and any
 * stronger peak (or the edge), so noise ripple on a carrier's shoulder is not
 * a second peak.
 */
export function findPeaks(
  values: readonly number[],
  first: number,
  last: number,
  prominenceDb = 6,
): number[] {
  first = Math.max(0, first);
  last = Math.min(values.length - 1, last);
  const candidates: number[] = [];
  for (let i = first; i <= last; i++) {
    const left = i === first ? -Infinity : values[i - 1],
      right = i === last ? -Infinity : values[i + 1];
    // Plateaus count once, at their first bin.
    if (values[i] > left && values[i] >= right) candidates.push(i);
  }
  const prominent = candidates.filter((i) => {
    let lowLeft = values[i],
      lowRight = values[i];
    let k = i - 1;
    for (; k >= first && values[k] <= values[i]; k--) lowLeft = Math.min(lowLeft, values[k]);
    const leftBounded = k >= first;
    k = i + 1;
    for (; k <= last && values[k] <= values[i]; k++) lowRight = Math.min(lowRight, values[k]);
    const rightBounded = k <= last;
    // The key col is the higher of the two sides that lead to a stronger peak;
    // an unbounded side (no stronger peak beyond) does not limit prominence.
    const col =
      leftBounded && rightBounded
        ? Math.max(lowLeft, lowRight)
        : leftBounded
          ? lowLeft
          : rightBounded
            ? lowRight
            : Math.min(lowLeft, lowRight);
    return values[i] - col >= prominenceDb;
  });
  return prominent.sort((a, b) => values[b] - values[a] || a - b);
}

/**
 * The next peak below the one at `current` (by level), as on an analyzer's
 * "next peak" key; the strongest peak when `current` is not a peak.
 */
export function nextPeak(peaks: readonly number[], values: readonly number[], current: number) {
  if (!peaks.length) return -1;
  const at = peaks.indexOf(current);
  if (at >= 0) return peaks[Math.min(at + 1, peaks.length - 1)];
  const level = current >= 0 ? values[current] : Infinity;
  return peaks.find((p) => values[p] < level) ?? peaks[0];
}

export function markerReadouts(
  markers: readonly SpectrumMarker[],
  values: readonly number[],
  held: readonly number[] | null,
  lo: number,
  rate: number,
  traces: { min?: readonly number[] | null; average?: readonly number[] | null } = {},
): MarkerReadout[] {
  const n = values.length;
  const at = (trace: readonly number[] | null | undefined, i: number) =>
    i < 0 || trace?.length !== n ? null : trace[i];
  const rows = markers.map((m) => {
    const i = n ? frequencyBin(m.frequency, n, lo, rate) : -1;
    return {
      id: m.id,
      frequency: m.frequency,
      level: i < 0 ? null : values[i],
      held: at(held, i),
      min: at(traces.min, i),
      average: at(traces.average, i),
    };
  });
  const reference = rows[0];
  return rows.map((row, k) => ({
    ...row,
    deltaKHz: k === 0 || !reference ? null : (row.frequency - reference.frequency) * 1e3,
    deltaDb:
      k === 0 || reference?.level == null || row.level === null
        ? null
        : row.level - reference.level,
  }));
}

/** The lowest free marker number, so M1..M4 are reused after a removal. */
export function freeMarkerId(markers: readonly SpectrumMarker[]) {
  for (let id = 1; id <= maxMarkers; id++) if (!markers.some((m) => m.id === id)) return id;
  return -1;
}

/**
 * The strongest bin between two frequencies: one screen pixel can span several
 * bins, and the trace drawn there shows the strongest of them. -1 off band.
 */
export function strongestBin(
  values: readonly number[],
  from: number,
  to: number,
  lo: number,
  rate: number,
) {
  const n = values.length,
    a = Math.max(0, Math.round(((Math.min(from, to) - lo) / rate + 0.5) * n)),
    b = Math.min(n - 1, Math.round(((Math.max(from, to) - lo) / rate + 0.5) * n));
  if (a > b) return frequencyBin((from + to) / 2, n, lo, rate);
  let best = a;
  for (let i = a + 1; i <= b; i++) if (values[i] > values[best]) best = i;
  return best;
}
