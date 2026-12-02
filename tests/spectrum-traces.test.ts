import { expect, test } from 'vitest';
import { SpectrumTraces, waterfallRows } from '../src/lib/spectrum-traces';
import { spectrumFooterText, waterfallPixel } from '../src/lib/spectrum-view';

test('the waterfall keeps the newest rows, and clearing keeps receive times', () => {
  const traces = new SpectrumTraces();
  for (let n = 0; n < waterfallRows + 5; n++) traces.push([n], n);
  expect(traces.history).toHaveLength(waterfallRows);
  expect(traces.history[0]).toEqual([waterfallRows + 4]);
  expect(traces.historyTimes[waterfallRows - 1]).toBe(5);
  traces.peaks = [1];
  traces.clear();
  expect(traces.history).toEqual([]);
  expect(traces.peaks).toEqual([]);
  expect(traces.historyTimes).toHaveLength(waterfallRows);
  traces.reset();
  expect(traces.historyTimes).toEqual([]);
});

test('waterfall colours run from dark blue to warm white', () => {
  const data = new Uint8ClampedArray(8);
  waterfallPixel(data, 0, 0);
  waterfallPixel(data, 4, 1);
  expect([...data]).toEqual([9, 20, 33, 255, 251, 208, 45, 255]);
});

test('the footer names the demo frame or the live counters', () => {
  expect(spectrumFooterText('import', undefined, null)).toBe(
    'Spectrum and packets share the tuned channel',
  );
  expect(spectrumFooterText('live', undefined, null)).toBe(
    'Native DSP · 0 dropped samples · 0 decoded · 0 sync candidates · 0 checksum failures',
  );
  const pluto = {
    transportContinuity: 'checked',
    queueDroppedSamples: 0,
    deviceOverflows: 3,
    sourceGapSamples: 100,
    samples: 1000,
  } as unknown as Parameters<typeof spectrumFooterText>[2];
  expect(spectrumFooterText('live', undefined, pluto)).toBe(
    'Native DSP · 0 dropped samples · 3 receive overflows (samples lost before USB; lower the sample rate) · captures cover 90% of air time · 0 decoded · 0 sync candidates · 0 checksum failures',
  );
});
