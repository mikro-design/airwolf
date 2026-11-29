import { expect, test } from 'vitest';
import { averageTrace, channelPower } from '../src/lib/channel-power';

const db = (p: number) => 10 * Math.log10(p);

test('flat noise integrates to the per-bin level plus the bin count, less the Hann ENBW', () => {
  // 2048 bins at 20 MS/s around 2437 MHz: a 10 MHz band holds 1024 bins.
  const v = Array.from({ length: 2048 }, () => -100);
  const r = channelPower(v, 2437, 20, 2432, 2442)!;
  expect(r.bins).toBe(1024);
  expect(r.powerDb).toBeCloseTo(-100 + db(1024 / 1.5), 6);
  expect(r.low).toBeCloseTo(2432 - 20 / 2048 / 2, 6);
  expect(r.high).toBeCloseTo(2442 - 20 / 2048 / 2, 6);
  // Flat: 99% of the power spans 99% of the band (to a bin each side).
  expect(r.obwMHz).toBeGreaterThan(9.85);
  expect(r.obwMHz).toBeLessThan(9.95);
});

test('a Hann-shaped tone reads its own power', () => {
  // Tone-normalized: the peak bin reads the tone power, the neighbours -6 dB.
  const v = Array.from({ length: 2048 }, () => -150);
  v[1229] = -30;
  v[1228] = v[1230] = -30 + db(0.25);
  const r = channelPower(v, 2437, 20, 2427, 2447)!;
  expect(r.powerDb).toBeCloseTo(-30, 2);
  // Its 99% bandwidth is the three bins.
  expect(r.obwMHz).toBeCloseTo((3 * 20) / 2048, 6);
  expect((r.obwLow + r.obwHigh) / 2).toBeCloseTo(2437 + (205 / 2048) * 20, 6);
});

test('the band is clipped to the sampled band; an empty band is null', () => {
  const v = Array.from({ length: 2048 }, () => -100);
  const r = channelPower(v, 2437, 20, 2400, 2437)!;
  expect(r.bins).toBe(1024);
  expect(channelPower(v, 2437, 20, 2500, 2510)).toBeNull();
  expect(channelPower(v, 2437, 20, 2440, 2440)).toBeNull();
  expect(channelPower([], 2437, 20, 2430, 2440)).toBeNull();
});

test('the average trace moves 1/16 of the way in linear power', () => {
  const a = averageTrace([-100], [-90]);
  expect(a[0]).toBeCloseTo(db((15 / 16) * 1e-10 + (1 / 16) * 1e-9), 9);
  // A new length starts from the current values.
  expect(averageTrace([], [-50, -60])).toEqual([-50, -60]);
  // A steady input converges to itself.
  let t = [-100];
  for (let k = 0; k < 200; k++) t = averageTrace(t, [-40]);
  expect(t[0]).toBeCloseTo(-40, 3);
});
