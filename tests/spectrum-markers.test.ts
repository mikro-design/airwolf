import { expect, test } from 'vitest';
import {
  binFrequency,
  findPeaks,
  frequencyBin,
  freeMarkerId,
  markerReadouts,
  nextPeak,
  snapToPeak,
  strongestBin,
} from '../src/lib/spectrum-markers';

test('bins map to frequencies the way the plot draws them, and back', () => {
  // 2048 bins at 20 MS/s around a 2440 MHz LO: bin 1024 is the LO.
  expect(binFrequency(1024, 2048, 2440, 20)).toBe(2440);
  expect(binFrequency(0, 2048, 2440, 20)).toBe(2430);
  expect(frequencyBin(2440, 2048, 2440, 20)).toBe(1024);
  expect(frequencyBin(2437, 2048, 2440, 20)).toBe(717);
  expect(binFrequency(717, 2048, 2440, 20)).toBeCloseTo(2437, 1);
  expect(frequencyBin(2429.9, 2048, 2440, 20)).toBe(-1);
  expect(frequencyBin(2450, 2048, 2440, 20)).toBe(-1);
});

const floor = (n: number) => Array.from({ length: n }, (_, i) => -100 + ((i * 7919) % 3));

test('peaks are strongest first and ignore ripple on a carrier', () => {
  const v = floor(200);
  // A carrier at 50 with a 2 dB ripple bump on its shoulder, and a weaker one at 150.
  for (let i = 40; i <= 60; i++) v[i] = -40 - Math.abs(i - 50);
  v[45] = -33; // a ripple bump of under 6 dB beside the carrier peak
  v[150] = -60;
  v[151] = -65;
  const peaks = findPeaks(v, 0, 199);
  expect(peaks[0]).toBe(45);
  expect(peaks).toContain(150);
  expect(peaks).not.toContain(50);
  // Noise ripple (3 dB) is not a peak at 6 dB prominence.
  expect(peaks.every((p) => v[p] > -90)).toBe(true);
  // A restricted range only searches the visible bins.
  expect(findPeaks(v, 100, 199)).toEqual([150]);
});

test('next peak steps down by level, as on an analyzer', () => {
  const v = floor(100);
  v[10] = -30;
  v[50] = -50;
  v[90] = -70;
  const peaks = findPeaks(v, 0, 99);
  expect(peaks).toEqual([10, 50, 90]);
  expect(nextPeak(peaks, v, 10)).toBe(50);
  expect(nextPeak(peaks, v, 50)).toBe(90);
  expect(nextPeak(peaks, v, 90)).toBe(90);
  // From a bin that is not a peak: the next peak below its level.
  expect(nextPeak(peaks, v, 30)).toBe(10);
  expect(nextPeak(peaks, v, -1)).toBe(10);
  expect(nextPeak([], v, 10)).toBe(-1);
});

test('a click snaps to the nearby peak it meant', () => {
  const v = floor(100);
  v[42] = -40;
  expect(snapToPeak(v, 40, 3)).toBe(42);
  expect(snapToPeak(v, 30, 3)).not.toBe(42);
});

test('readouts give level, max hold and the delta to M1; off-band markers say so', () => {
  const v = floor(2048),
    held = v.map((x) => x + 10);
  v[717] = -40;
  v[1331] = -55;
  const rows = markerReadouts(
    [
      { id: 1, frequency: binFrequency(717, 2048, 2440, 20) },
      { id: 2, frequency: binFrequency(1331, 2048, 2440, 20) },
      { id: 3, frequency: 2500 },
    ],
    v,
    held,
    2440,
    20,
  );
  expect(rows[0]).toMatchObject({
    id: 1,
    level: -40,
    held: held[717],
    deltaKHz: null,
    deltaDb: null,
  });
  expect(rows[1].level).toBe(-55);
  expect(rows[1].deltaDb).toBe(-15);
  expect(rows[1].deltaKHz).toBeCloseTo(((1331 - 717) / 2048) * 20e3, 6);
  expect(rows[2]).toMatchObject({ level: null, held: null, deltaDb: null });
  // Without max hold there is no held level.
  expect(markerReadouts([{ id: 1, frequency: 2440 }], v, null, 2440, 20)[0].held).toBeNull();
});

test('marker numbers are reused after a removal, up to four', () => {
  expect(freeMarkerId([])).toBe(1);
  expect(
    freeMarkerId([
      { id: 1, frequency: 1 },
      { id: 3, frequency: 1 },
    ]),
  ).toBe(2);
  expect(freeMarkerId([1, 2, 3, 4].map((id) => ({ id, frequency: 1 })))).toBe(-1);
});

test('the cursor reads the strongest bin under its pixel', () => {
  const v = floor(2048);
  v[1229] = -30;
  // One pixel of 16 kHz around 2438.995 MHz covers bin 1229 (2439.0020 MHz).
  expect(strongestBin(v, 2438.987, 2439.003, 2440 - 3, 20)).toBe(1229);
  expect(strongestBin(v, 2420, 2420.01, 2437, 20)).toBe(-1);
});

test('readouts include min-hold and average levels when those traces are on', () => {
  const v = Array.from({ length: 2048 }, () => -90),
    min = v.map(() => -95),
    avg = v.map(() => -92);
  const [row] = markerReadouts([{ id: 1, frequency: 2440 }], v, null, 2440, 20, {
    min,
    average: avg,
  });
  expect(row).toMatchObject({ level: -90, min: -95, average: -92 });
  // A trace of another length (just enabled, not yet updated) reads nothing.
  expect(
    markerReadouts([{ id: 1, frequency: 2440 }], v, null, 2440, 20, { min: [-1] })[0].min,
  ).toBeNull();
  expect(markerReadouts([{ id: 1, frequency: 2440 }], v, null, 2440, 20)[0]).toMatchObject({
    min: null,
    average: null,
  });
});
