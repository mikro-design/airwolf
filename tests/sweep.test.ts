import { expect, test } from 'vitest';
import {
  Occupancy,
  decodeBins,
  heatHistory,
  heatRow,
  detect,
  decoderFrontEnd,
  likelySpur,
  localFloor,
  mergeRanges,
  sweepRanges,
  verificationTargets,
  clippedSpans,
  backedOffRange,
  backedOffSpans,
  rangeClipShare,
} from '../src/lib/sweep';
import type { RadioConfig, SweepFrame } from '../src/lib/types';

const binHz = 39062.5;
const swept = ([low, high]: [number, number]) => low + 20 * Math.ceil((high - low) / 20);

function encode(values: number[]) {
  return btoa(
    String.fromCharCode(
      ...values.map((v) =>
        Number.isNaN(v) ? 0 : Math.max(1, Math.min(255, Math.round(2 * (v + 127.5)))),
      ),
    ),
  );
}

// A range of noise with emissions painted in: [lowMHz, highMHz, peak dB, mean dB].
function frame(
  startMHz: number,
  stopMHz: number,
  emitters: [number, number, number, number][],
  seed = 1,
) {
  const startHz = startMHz * 1e6 - 9765.625 / 2,
    bins = Math.round(((stopMHz - startMHz) * 1e6) / binHz);
  let state = seed;
  const noise = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) * 3;
  const peak: number[] = [],
    mean: number[] = [];
  for (let i = 0; i < bins; i++) {
    const mhz = (startHz + (i + 0.5) * binHz) / 1e6;
    const e = emitters.find(([low, high]) => mhz >= low && mhz < high);
    peak.push(e ? e[2] + noise() : -52 + noise());
    mean.push(e ? e[3] + noise() : -62 + noise());
  }
  return { startHz, stopHz: stopMHz * 1e6, bins, peak: encode(peak), mean: encode(mean) };
}
const sweep = (ranges: SweepFrame['ranges']): SweepFrame => ({
  time: 0,
  passes: 20,
  blocks: 1000,
  rejectedBlocks: 0,
  binHz,
  lnaGain: 32,
  vgaGain: 24,
  ranges,
});
const base: RadioConfig = { frequency: 2402, sampleRate: 8, lna: 32, vga: 24, serial: 'abc' };

test('the wire form decodes to dB with unmeasured bins as NaN', () => {
  const bins = decodeBins(encode([-60, NaN, 0]), 3);
  expect(bins[0]).toBe(-60);
  expect(bins[1]).toBeNaN();
  expect(bins[2]).toBe(0);
});

test('every preset fits the firmware: at most 10 ranges, no overlap once extended to 20 MHz steps', () => {
  for (const preset of ['all', 'ism24', 'wifi5', 'lte', 'subghz', 'full'] as const) {
    const ranges = sweepRanges(preset);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.length).toBeLessThanOrEqual(10);
    for (let i = 1; i < ranges.length; i++)
      expect(ranges[i][0]).toBeGreaterThanOrEqual(swept(ranges[i - 1]));
    for (const [low, high] of ranges) {
      expect(Number.isInteger(low) && Number.isInteger(high)).toBe(true);
      expect(low).toBeGreaterThanOrEqual(1);
      expect(high).toBeLessThanOrEqual(6000);
    }
  }
  const all = sweepRanges('all');
  const covers = (mhz: number) => all.some(([low, high]) => mhz >= low && mhz <= high);
  for (const mhz of [2402, 2480, 5180, 5825, 1575.42, 1842.5, 806, 945, 2140, 2655, 868.3, 915])
    expect(covers(mhz), `${mhz} MHz`).toBe(true);
});

test('merging keeps the closest ranges together first', () => {
  expect(
    mergeRanges(
      [
        [100, 120],
        [125, 140],
        [500, 520],
        [900, 920],
      ],
      3,
    ),
  ).toEqual([
    [100, 140],
    [500, 520],
    [900, 920],
  ]);
});

test('a 2.4 GHz survey finds Wi-Fi, BLE advertising and Zigbee and plans one decoder tuning each', () => {
  const occupancy = new Occupancy();
  for (let n = 0; n < 6; n++)
    occupancy.add(
      sweep([
        frame(
          2400,
          2500,
          [
            [2428, 2446, -38, -48], // Wi-Fi CH 6, busy
            [2401.1, 2402.9, -40, -60], // BLE advertising CH 37: bursts only
            [2424.4, 2425.6, -41, -61], // Zigbee CH 15
          ],
          n + 1,
        ),
      ]),
    );
  const emissions = detect(occupancy);
  const labels = emissions.flatMap((e) => e.candidates.map((c) => c.label));
  expect(labels).toContain('Wi-Fi 2.4 GHz · CH 6');
  expect(labels).toContain('BLE · CH 37 · advertising');
  expect(labels).toContain('Zigbee / 802.15.4 · CH 15');
  const wifi = emissions.find((e) => e.candidates.some((c) => c.protocol === 'wifi'))!;
  expect(wifi.bandwidthHz / 1e6).toBeCloseTo(18, 0);
  expect(wifi.activity).toBe(1);
  expect(emissions).toHaveLength(3);

  const targets = verificationTargets(emissions, base);
  expect(targets.map((t) => [t.config.decoder, t.config.frequency, t.config.sampleRate])).toEqual(
    expect.arrayContaining([
      ['wifi', 2437, 20],
      ['ble', 2402, 8],
      ['zigbee', 2425, 8],
    ]),
  );
  // Strongest first, and the receiver settings carry through.
  expect(targets[0].config.decoder).toBe('wifi');
  expect(targets[0].config).toMatchObject({ serial: 'abc', lna: 32, vga: 24 });
  expect(targets.find((t) => t.config.decoder === 'ble')!.config.bleAdvertising).toBe(true);
});

test('adjacent LTE carriers split at their guard dip and land on the 100 kHz raster', () => {
  const occupancy = new Occupancy();
  occupancy.add(
    sweep([
      frame(1800, 1880, [
        [1805.5, 1814.5, -35, -40], // 10 MHz carrier at 1810.0
        [1814.5, 1814.9, -54, -59], // guard dip
        [1814.9, 1823.9, -35, -40], // 10 MHz carrier at 1819.4
      ]),
    ]),
  );
  const carriers = detect(occupancy).map((e) => e.candidates.filter((c) => c.protocol === 'lte'));
  expect(carriers).toHaveLength(2);
  // Against the band edge (1805 MHz): its 10 MHz channel edge sits on it.
  expect(carriers[0][0].frequency).toBe(1810);
  expect(carriers[0][0].label).toBe('LTE band 3 · EARFCN 1250 · ~10 MHz');
  // Half a megahertz first: where operators put carriers.
  expect(carriers[1].map((c) => c.frequency).slice(0, 2)).toEqual([1819.5, 1819.4]);
});

test('a quiet band reports nothing', () => {
  const occupancy = new Occupancy();
  for (let n = 0; n < 4; n++) occupancy.add(sweep([frame(2400, 2500, [], n + 7)]));
  expect(detect(occupancy)).toEqual([]);
});

test('BLE data-channel energy is reported but not offered for blind decoding', () => {
  const occupancy = new Occupancy();
  occupancy.add(sweep([frame(2400, 2500, [[2409.2, 2410.8, -42, -60]])]));
  const [e] = detect(occupancy);
  const ble = e.candidates.find((c) => c.protocol === 'ble')!;
  expect(ble.label).toBe('BLE · CH 3 · data');
  expect(ble.verifiable).toBe(false);
  // 2410 MHz is also Zigbee channel 12, which can be decoded blind.
  expect(verificationTargets([e], base).map((t) => t.config.decoder)).toEqual(['zigbee']);
});

test("the receiver's own clock harmonics are flagged, not offered to decoders", () => {
  // Constant 80 kHz tones at whole megahertz, as a HackRF shows at 440, 760 or 1880 MHz.
  expect(likelySpur({ centerHz: 1880.01e6, bandwidthHz: 78e3, activity: 1 })).toBe(true);
  expect(likelySpur({ centerHz: 868.1e6, bandwidthHz: 78e3, activity: 1 })).toBe(false); // off the MHz grid
  expect(likelySpur({ centerHz: 868e6, bandwidthHz: 125e3 * 2, activity: 1 })).toBe(false); // too wide
  expect(likelySpur({ centerHz: 868e6, bandwidthHz: 78e3, activity: 0.2 })).toBe(false); // bursty
  const occupancy = new Occupancy();
  occupancy.add(sweep([frame(860, 880, [[865.98, 866.04, -40, -45]])]));
  const [spur] = detect(occupancy);
  expect(spur.spur).toBe(true);
  expect(spur.candidates).toEqual([]);
  expect(verificationTargets([spur], base)).toEqual([]);
});

test('a weak 5 GHz OFDM channel seen only in pieces is put back together', () => {
  const occupancy = new Occupancy();
  occupancy.add(
    sweep([
      frame(5150, 5250, [
        [5191.5, 5194.6, -41, -60],
        [5195.4, 5199.1, -42, -61],
        [5200.4, 5203.9, -41, -60],
        [5205.1, 5208.3, -42, -61],
      ]),
    ]),
  );
  const [wifi, ...rest] = detect(occupancy);
  expect(rest).toEqual([]);
  expect(wifi.candidates[0].label).toBe('Wi-Fi 5 GHz · CH 40');
});

test('a distant LTE cell only 4 dB over the noise per bin is found from its 1 MHz average', () => {
  // As measured live in band 7: a 20 MHz carrier at 2630.0 MHz, under the
  // per-bin thresholds everywhere, its skirts sinking into the noise.
  const occupancy = new Occupancy();
  for (let n = 0; n < 6; n++)
    occupancy.add(
      sweep([
        frame(
          2620,
          2690,
          [
            [2621, 2621.6, -49, -60.5],
            [2621.6, 2638.4, -46, -58],
            [2638.4, 2639, -49, -60.5],
          ],
          n + 3,
        ),
      ]),
    );
  const lte = detect(occupancy).filter((e) => e.candidates.some((c) => c.protocol === 'lte'));
  expect(lte).toHaveLength(1);
  expect(lte[0].bandwidthHz / 1e6).toBeGreaterThan(15);
  expect(lte[0].candidates[0]).toMatchObject({ frequency: 2630, lteBand: 7 });
  expect(lte[0].candidates[0].label).toBe('LTE band 7 · EARFCN 2850 · ~20 MHz');
});

test('a steady block in a Wi-Fi band is not called Wi-Fi: Wi-Fi contends, so it bursts', () => {
  const occupancy = new Occupancy();
  // Max-hold only 3 dB over the mean: on the air all the time at constant power.
  occupancy.add(sweep([frame(5150, 5250, [[5191, 5209, -40, -43]])]));
  const [steady] = detect(occupancy);
  expect(steady.crest).toBeLessThan(10);
  expect(steady.candidates.filter((c) => c.protocol === 'wifi')).toEqual([]);
});

test('each decoder tuning gets the gain its emission was measured at', () => {
  const sweep = { lna: 40, vga: 24, amp: true }; // 78 dB
  // Weak: 8 dB more than the sweep, the most it may add.
  expect(decoderFrontEnd(-60, sweep)).toEqual({ lna: 40, vga: 32, amp: true });
  // Strong: brought down so its peak sits near -20 dBFS.
  expect(decoderFrontEnd(-7, sweep)).toEqual({ lna: 40, vga: 12, amp: true });
  // Very strong: the amp goes off before the LNA drops.
  expect(decoderFrontEnd(10, sweep)).toEqual({ lna: 32, vga: 16, amp: false });
});

test('the local floor is the 20th percentile of each ±3-block window, NaN bins excluded', () => {
  // Reference: a fresh sort per block, as the floor was first written.
  const reference = (values: Float32Array) => {
    const blocks = Math.ceil(values.length / 128),
      out = new Float32Array(values.length);
    for (let b = 0; b < blocks; b++) {
      const first = Math.max(0, Math.min(b - 3, blocks - 7));
      const window = [...values.subarray(first * 128, Math.min(values.length, (first + 7) * 128))]
        .filter((v) => !Number.isNaN(v))
        .sort((x, y) => x - y);
      const floor = window.length ? window[Math.floor(0.2 * (window.length - 1))] : NaN;
      out.fill(floor, b * 128, Math.min(values.length, (b + 1) * 128));
    }
    return out;
  };
  let state = 5;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (const length of [1, 127, 128, 700, 896, 5000, 40001]) {
    const values = new Float32Array(length);
    for (let i = 0; i < length; i++)
      values[i] = random() < 0.1 ? NaN : Math.round(-60 + 30 * random() ** 3);
    if (length > 1000) values.fill(NaN, 1000, 1900); // whole unmeasured blocks
    expect(localFloor(values)).toEqual(reference(values));
  }
});

test('each emission records when it was first and last seen above the floor', () => {
  const o = new Occupancy();
  const at = (time: number, on: boolean) =>
    o.add({ ...sweep([frame(2400, 2440, on ? [[2420, 2422, -20, -25]] : [], time)]), time });
  at(1000, false);
  at(1500, true);
  at(2000, false);
  at(2500, true);
  at(3000, false);
  const [e] = detect(o).filter((x) => x.centerHz > 2419e6 && x.centerHz < 2423e6);
  expect(e.firstSeen).toBe(1500);
  expect(e.lastSeen).toBe(2500);
  expect(o.start).toBe(1000);
  expect(o.time).toBe(3000);
});

test('the heat map keeps one max-hold row per frame, newest first, oldest overwritten', () => {
  const o = new Occupancy();
  for (let t = 0; t < 3; t++)
    o.add({
      ...sweep([frame(2400, 2440, t === 1 ? [[2420, 2422, -20, -25]] : [], t + 1)]),
      time: t,
    });
  const h = o.ranges[0].history;
  expect(h.count).toBe(3);
  expect(h.columns).toBe(Math.min(o.ranges[0].peak.length, 2048));
  const level = (row: Uint8Array) => Math.max(...row) / 2 - 127.5;
  expect(level(heatRow(h, 1)!)).toBeGreaterThan(-25); // the burst frame
  expect(level(heatRow(h, 0)!)).toBeLessThan(-45);
  expect(heatRow(h, 3)).toBeUndefined();
  const ring = heatHistory(10, 2);
  ring.count = 2;
  ring.head = 0;
  ring.rows.set([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
  expect(heatRow(ring, 0)![0]).toBe(2);
  expect(heatRow(ring, 1)![0]).toBe(1);
});

test('a burst in one sweep sets max-hold but not the usual level', () => {
  const occupancy = new Occupancy();
  for (let n = 0; n < 9; n++)
    occupancy.add(
      sweep([frame(1500, 1600, [[1527, 1528, n === 4 ? -22 : -45, n === 4 ? -40 : -55]], n + 1)]),
    );
  const e = detect(occupancy).find((x) => x.lowHz <= 1527.5e6 && x.highHz >= 1527.5e6)!;
  // The fixture adds 0-3 dB of noise to every bin.
  expect(e.peak).toBeGreaterThanOrEqual(-22);
  expect(e.typical).toBeGreaterThanOrEqual(-45);
  expect(e.typical).toBeLessThanOrEqual(-42);
});

test('sweep clipping: per slice, per emission, and full-scale decoder gain', () => {
  const occupancy = new Occupancy();
  // 2400-2440 MHz: 8 slices of 5 MHz; the slice at 2420-2425 clips in 3 of 4 frames.
  for (let n = 0; n < 4; n++) {
    const r = frame(2400, 2440, [
      [2419.2, 2420.8, -20, -38],
      [2402, 2403, -30, -40],
    ]);
    occupancy.add(
      sweep([
        {
          ...r,
          clipped: [0, 0, 0, 0, n < 3 ? 0.01 : 0, 0.00005, n ? 0 : null, 0],
        },
      ]),
    );
  }
  const range = occupancy.ranges[0];
  expect([...range.clipFrames!]).toEqual([0, 0, 0, 0, 3, 0, 0, 0]);
  expect([...range.clipMeasured!]).toEqual([4, 4, 4, 4, 4, 4, 3, 4]);
  expect(clippedSpans(occupancy)).toEqual([
    { low: expect.closeTo(2420, 1), high: expect.closeTo(2425, 1), share: 0.75 },
  ]);
  const emissions = detect(occupancy);
  const strong = emissions.find((e) => e.centerHz > 2419e6 && e.centerHz < 2421e6)!,
    weak = emissions.find((e) => e.centerHz < 2404e6)!;
  expect(strong.clipped).toBe(0.75);
  expect(weak.clipped).toBe(0);
  // The clipped emission's decoder gain is chosen as if it were at 0 dBFS.
  const front = { lna: 40, vga: 24, amp: true };
  const [t] = verificationTargets([strong], base, front);
  expect({ lna: t.config.lna, vga: t.config.vga, amp: t.config.amp }).toEqual(
    decoderFrontEnd(0, front),
  );
  expect(verificationTargets([{ ...strong, clipped: undefined }], base, front)[0].config.amp).toBe(
    decoderFrontEnd(strong.peak, front).amp,
  );
});

test('sweep frames without clip shares leave clipping unmeasured', () => {
  const occupancy = new Occupancy();
  occupancy.add(sweep([frame(2400, 2440, [[2420.5, 2421.5, -20, -30]])]));
  expect(occupancy.ranges[0].clipFrames).toBeUndefined();
  expect(clippedSpans(occupancy)).toEqual([]);
  expect(detect(occupancy).every((e) => e.clipped === undefined)).toBe(true);
});

test('a band swept again lower reads as at the first gain', () => {
  const occupancy = new Occupancy();
  for (let n = 0; n < 4; n++)
    occupancy.add(
      sweep([
        {
          ...frame(2400, 2440, [[2419.2, 2420.8, -34, -52]], n + 1),
          clipped: Array(8).fill(n ? 0 : 0.2),
        },
      ]),
    );
  const range = occupancy.ranges[0];
  expect(rangeClipShare(range)).toBe(0.25);
  const lower = backedOffRange(range, 22, { lna: 32, vga: 24, amp: false });
  occupancy.ranges = [lower];
  const [e] = detect(occupancy).filter((x) => x.centerHz > 2419e6 && x.centerHz < 2421e6);
  expect(e.peak).toBeGreaterThan(-34 + 22 - 1);
  expect(e.typical).toBeGreaterThan(-34 + 22 - 1);
  expect(backedOffSpans(occupancy)).toEqual([
    { low: 2400, high: 2440, gain: { lna: 32, vga: 24, amp: false }, offsetDb: 22 },
  ]);
});
