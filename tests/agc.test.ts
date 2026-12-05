import { expect, test } from 'vitest';
import { clipShare, frameLimitDb, lowered, overloaded, quiet, raised } from '../src/lib/agc';
import type { SurveyResult } from '../src/lib/forensics';

const row = (extra: Partial<SurveyResult> & { decoder?: string; backend?: string } = {}) =>
  ({
    config: {
      backend: extra.backend ?? 'hackrf',
      decoder: extra.decoder ?? 'ble',
      lna: 40,
      vga: 24,
      amp: true,
    },
    samples: 8e6,
    ...extra,
  }) as SurveyResult;

test('overload: clipping beyond 1 in 10,000 samples, or a frame near full scale', () => {
  expect(overloaded(row())).toBe(false);
  expect(overloaded(row({ clipped: 800, clippedOf: 8e6 }))).toBe(false);
  expect(overloaded(row({ clipped: 801, clippedOf: 8e6 }))).toBe(true);
  expect(clipShare(row({ clipped: 80, clippedOf: 8e5 }))).toBe(1e-4);
  // Constant envelope at -3 dBFS; Wi-Fi OFDM peaks about 10 dB above its mean.
  expect(overloaded(row({ frameMaxDb: -3.5 }))).toBe(false);
  expect(overloaded(row({ frameMaxDb: -2.5 }))).toBe(true);
  expect(frameLimitDb('wifi')).toBe(-12);
  expect(overloaded(row({ decoder: 'wifi', frameMaxDb: -10 }))).toBe(true);
  // The Pluto has its own AGC; the FSW its reference level.
  expect(overloaded(row({ backend: 'pluto', frameMaxDb: 2, clipped: 1e6, clippedOf: 8e6 }))).toBe(
    false,
  );
});

test('gain steps down amp first, then LNA, then IF; and back up the same way', () => {
  const top = { lna: 40, vga: 24, amp: true };
  const steps = [top];
  for (let f = lowered(top); f; f = lowered(f)) steps.push(f);
  expect(steps.slice(0, 4)).toEqual([
    top,
    { lna: 40, vga: 24, amp: false },
    { lna: 32, vga: 24, amp: false },
    { lna: 24, vga: 24, amp: false },
  ]);
  expect(steps.at(-1)).toEqual({ lna: 0, vga: 0, amp: false });
  // Up: IF first (reverse), never past where the plan started.
  expect(raised({ lna: 24, vga: 24, amp: false }, top)).toEqual({ lna: 32, vga: 24, amp: false });
  expect(raised({ lna: 40, vga: 24, amp: false }, top)).toEqual(top);
  expect(raised(top, top)).toBeNull();
  expect(raised({ lna: 40, vga: 16, amp: false }, top)).toEqual({ lna: 40, vga: 24, amp: false });
});

test('quiet: nothing clipped and every frame well below the limit', () => {
  expect(quiet(row({ frameMaxDb: -20 }))).toBe(true);
  expect(quiet(row({ frameMaxDb: -15 }))).toBe(false);
  expect(quiet(row({ frameMaxDb: -30, clipped: 1, clippedOf: 8e6 }))).toBe(false);
  expect(quiet(row())).toBe(true);
});
