import { expect, test } from 'vitest';
import { spectrumChannelGuide, spectrumPixels, spectrumViewport } from '../src/lib/spectrum';
import { createRequire } from 'node:module';
const { validateSpectrum } = createRequire(import.meta.url)('../electron/radio.cjs');

test('every offered rate centers CH 39 without showing uncaptured or wrapped frequencies', () => {
  for (const rate of [8, 10, 16, 20]) {
    for (const offset of [0, rate / 4, -rate / 4]) {
      const lo = 2480 + offset;
      for (const zoom of [1, 2, 4, 8]) {
        const view = spectrumViewport(2480, rate, lo, zoom);
        expect(view.span).toBe((offset ? rate / 2 : rate) / zoom);
        expect(view.cropStart).toBeGreaterThanOrEqual(0);
        expect(view.cropStart + view.cropWidth).toBeLessThanOrEqual(1);
        // Independently map FFT positions back to RF, including the central bin.
        const left = lo - rate / 2 + view.cropStart * rate;
        const right = left + view.cropWidth * rate;
        expect((left + right) / 2).toBe(2480);
        const channelBin = ((2480 - lo) / rate + 0.5) * 2048;
        expect((channelBin / 2048 - view.cropStart) / view.cropWidth).toBe(0.5);
      }
    }
  }
});

test('protocol guides distinguish channel spacing from nominal GFSK deviation', () => {
  expect(spectrumChannelGuide('ble', 2480)).toEqual({
    label: 'BLE CH 39 · LE 1M',
    spacingMHz: 2,
    deviationKHz: 250,
  });
  expect(spectrumChannelGuide('ble', 2404, '2m')?.deviationKHz).toBe(500);
  expect(spectrumChannelGuide('ble', 2404, 'coded')?.deviationKHz).toBe(250);
  for (const profile of ['zigbee', '15p4']) {
    expect(spectrumChannelGuide(profile, 2480)?.spacingMHz).toBe(5);
    expect(spectrumChannelGuide(profile, 2480)?.deviationKHz).toBeNull();
  }
  // Never borrow guides from a packet selection, a nearby channel or another PHY.
  expect(spectrumChannelGuide('ble', 2480.001)).toBeNull();
  expect(spectrumChannelGuide('15p4', 2402)).toBeNull();
  expect(spectrumChannelGuide('enocean', 868.3)).toBeNull();
});

test('full capture keeps the center frequency in the middle and the whole sampled band in view', () => {
  for (const rate of [8, 10, 16, 20]) {
    const lo = 2402 + rate / 4;
    const view = spectrumViewport(2402, rate, lo, 'capture');
    // A spectrum analyzer's convention: the center frequency is the plot center.
    expect(view.center).toBe(2402);
    expect(view.pan).toBe(0);
    // Wide enough for the whole band on the far side of the LO.
    expect(view.span).toBe(rate * 1.5);
    expect(view.cropStart).toBeCloseTo(-0.5, 12);
    expect(view.cropStart + view.cropWidth).toBeCloseTo(1, 12);
    const values = Array(2048).fill(-100);
    values[512] = -30; // the selected channel, a quarter across the capture
    values[1792] = -20; // an upper-band tone outside the centred crop
    const columns = 384;
    const pixels = spectrumPixels(values, view.cropStart, view.cropWidth, columns);
    const columnOf = (f: number) => Math.floor((0.5 + (f - view.center) / view.span) * columns);
    expect(pixels[columns / 2]).toBe(-30);
    expect(pixels[columnOf(2402 + rate * 0.625)]).toBe(-20);
    // Left of the sampled band there is no data, not a repeated edge bin.
    expect(Number.isNaN(pixels[0])).toBe(true);
    expect(Number.isNaN(pixels[columnOf(lo - rate / 2) - 1])).toBe(true);
    expect(Number.isNaN(pixels[columnOf(lo - rate / 2) + 1])).toBe(false);
  }
  // Without offset tuning, Full capture is simply the sampled band.
  const plain = spectrumViewport(2440, 20, 2440, 'capture');
  expect([plain.center, plain.span, plain.cropStart, plain.cropWidth]).toEqual([2440, 20, 0, 1]);
});

test('panning stays inside the sampled band; zoom steps keep the center frequency', () => {
  // Zigbee 2425 MHz, LO 2427 MHz, 8 MS/s: sampled 2423-2431 MHz.
  expect(spectrumViewport(2425, 8, 2427, 1).center).toBe(2425);
  expect(spectrumViewport(2425, 8, 2427, 1, 100).center).toBe(2429);
  expect(spectrumViewport(2425, 8, 2427, 1, -100).center).toBe(2425);
  expect(spectrumViewport(2425, 8, 2427, 4, 3).center).toBe(2428);
  for (const zoom of [1, 2, 4, 8, 16, 32] as const)
    expect(spectrumViewport(2425, 8, 2427, zoom).center).toBe(2425);
  // Full capture already holds the whole band: it can only pan as far as
  // keeping all of it in view allows.
  expect(spectrumViewport(2425, 8, 2427, 'capture', 100).center).toBe(2429);
});

test('8 MS/s, 4 MHz crop preserves every narrow peak and maps the wanted channel correctly', () => {
  for (let bin = 0; bin < 1024; bin++) {
    const values = Array(2048).fill(-100);
    values[bin] = -20;
    const pixels = spectrumPixels(values, 0, 0.5, 256);
    expect(pixels[Math.floor(bin / 4)]).toBe(-20);
    expect([...pixels].filter((v) => v === -20)).toHaveLength(1);
  }
  // LO 2404 MHz: 2402 MHz is bin 512, at the middle of the 2400–2404 MHz crop.
  const values = Array(2048).fill(-100);
  values[512] = -6;
  expect(spectrumPixels(values, 0, 0.5, 256)[128]).toBe(-6);
  values[1200] = 0; // Outside the displayed band must not leak into its edge.
  expect(Math.max(...spectrumPixels(values, 0, 0.5, 256))).toBe(-6);
});

test('spectrum pixel buckets cover fractional crops and high zoom without NaN', () => {
  const values = Array.from({ length: 2048 }, (_, i) => -100 + i / 100);
  for (const zoom of [1, 2, 4, 8]) {
    const output = spectrumPixels(
      values,
      0.375 - 0.5 / zoom + (zoom === 1 ? 0.125 : 0),
      1 / zoom,
      1001,
    );
    expect([...output].every(Number.isFinite)).toBe(true);
  }
});

test('mean detector averages pixel power without taking a second peak or averaging dB', () => {
  expect(spectrumPixels([-20, -40], 0, 1, 1, 'mean')[0]).toBeCloseTo(
    10 * Math.log10((0.01 + 0.0001) / 2),
    5,
  );
  expect(spectrumPixels(Array(2048).fill(-70), 0, 1, 256, 'mean')[0]).toBeCloseTo(-70, 5);
});

test('native peak intervals validate all contributing FFT windows and retain old event compatibility', () => {
  const event = {
    version: 1,
    type: 'spectrum',
    synthetic: false,
    decoder: 'ble',
    frequencyHz: 2402000000,
    centerFrequencyHz: 2404000000,
    sampleRateHz: 8000000,
    time: 1,
    samples: 532480,
    firstSample: 0,
    endSample: 532480,
    spectrumWindows: 260,
    queueDroppedSamples: 0,
    displaySkipped: 0,
    packetQueueDrops: 0,
    decodedFrames: 0,
    syncCandidates: 0,
    crcFailures: 0,
    bins: Array(2048).fill(-70),
  };
  expect(validateSpectrum(event)).toEqual(event);
  expect(validateSpectrum({ ...event, spectrumWindows: 519, spectrumHopSamples: 1024 })).toEqual({
    ...event,
    spectrumWindows: 519,
    spectrumHopSamples: 1024,
  });
  for (const spectrumHopSamples of [0, 512, 1024.5, 4096, Infinity, null]) {
    expect(() => validateSpectrum({ ...event, spectrumHopSamples })).toThrow();
  }
  const meanBins = Array(2048).fill(-78);
  expect(validateSpectrum({ ...event, meanBins }).meanBins).toEqual(meanBins);
  for (const invalid of [
    null,
    [],
    Array(2048).fill(NaN),
    Array(2048).fill(-69),
    Array(2048).fill(-121),
  ]) {
    expect(() => validateSpectrum({ ...event, meanBins: invalid })).toThrow();
  }
  for (const spectrumWindows of [0, -1, 1.5, Infinity, 259]) {
    expect(() => validateSpectrum({ ...event, spectrumWindows })).toThrow();
  }
  expect(() => validateSpectrum({ ...event, endSample: 532481 })).toThrow();
  expect(() =>
    validateSpectrum({ ...event, spectrumWindows: undefined, endSample: 2048 }),
  ).not.toThrow();
});
