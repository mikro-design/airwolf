import { expect, test } from 'vitest';
import { PersistenceGrid, persistenceColor } from '../src/lib/persistence';

const full = { cropStart: 0, cropWidth: 1, reference: 0, range: 100 };

test('levels land in the row of their place on the axis, clamped like the trace', () => {
  const g = new PersistenceGrid(10, 100, full);
  expect(g.row(0)).toBe(0);
  expect(g.row(-50)).toBe(50);
  expect(g.row(-99.5)).toBe(99);
  expect(g.row(-150)).toBe(99);
  expect(g.row(20)).toBe(0);
});

test('a steady carrier is seen all the time, a burst at its share', () => {
  // 100 bins onto 10 columns: bins 30-39 are column 3.
  const g = new PersistenceGrid(10, 100, full);
  const frame = (burst: boolean) =>
    Array.from({ length: 100 }, (_, i) =>
      i >= 30 && i < 40 ? -20 : burst && i >= 70 && i < 80 ? -40 : -90,
    );
  for (let k = 0; k < 10; k++) g.add(frame(k % 4 === 0), k * 66, Infinity);
  expect(g.weight).toBe(10);
  expect(g.share(3, g.row(-20))).toBeCloseTo(1, 6);
  // Bursts in 3 of 10 frames.
  expect(g.share(7, g.row(-40))).toBeCloseTo(0.3, 6);
  expect(g.share(7, g.row(-90))).toBeCloseTo(0.7, 6);
  expect(g.share(3, g.row(-90))).toBe(0);
  expect(g.share(-1, 0)).toBe(0);
});

test('older spectra fade with the half-life; Infinity keeps them', () => {
  const g = new PersistenceGrid(1, 10, full);
  g.add([-5], 0, 1000);
  g.add([-95], 1000, 1000);
  // After one half-life the first frame weighs half as much as the new one.
  expect(g.share(0, g.row(-5))).toBeCloseTo(0.5 / 1.5, 6);
  expect(g.share(0, g.row(-95))).toBeCloseTo(1 / 1.5, 6);
  const kept = new PersistenceGrid(1, 10, full);
  kept.add([-5], 0, Infinity);
  kept.add([-95], 60_000, Infinity);
  expect(kept.share(0, kept.row(-5))).toBeCloseTo(0.5, 6);
  kept.clear();
  expect(kept.weight).toBe(0);
  expect(kept.share(0, kept.row(-5))).toBe(0);
});

test('only the displayed part of the capture is counted', () => {
  // Zoomed to the middle half: bins 25-74 of 100 over 5 columns.
  const g = new PersistenceGrid(5, 10, { ...full, cropStart: 0.25, cropWidth: 0.5 });
  const v = Array.from({ length: 100 }, (_, i) => (i < 25 || i >= 75 ? -5 : -95));
  g.add(v, 0, Infinity);
  for (let c = 0; c < 5; c++) {
    expect(g.share(c, g.row(-95))).toBeCloseTo(1, 6);
    expect(g.share(c, g.row(-5))).toBe(0);
  }
});

test('pixels: empty cells are transparent, rarer levels dimmer than common ones', () => {
  const g = new PersistenceGrid(1, 10, full);
  for (let k = 0; k < 100; k++) g.add([k % 10 === 0 ? -5 : -95], k, Infinity);
  const px = g.pixels();
  const alpha = (row: number) => px[row * 4 + 3];
  expect(alpha(g.row(-50))).toBe(0);
  expect(alpha(g.row(-5))).toBeGreaterThan(0);
  expect(alpha(g.row(-95))).toBeGreaterThan(alpha(g.row(-5)));
  expect(persistenceColor(0)).toEqual([30, 40, 120]);
  expect(persistenceColor(1)).toEqual([255, 250, 220]);
});

test('a grid matches only the same size and view', () => {
  const g = new PersistenceGrid(10, 20, full);
  expect(g.matches(10, 20, { ...full })).toBe(true);
  expect(g.matches(11, 20, full)).toBe(false);
  expect(g.matches(10, 20, { ...full, reference: -10 })).toBe(false);
  expect(g.matches(10, 20, { ...full, cropStart: 0.1 })).toBe(false);
});

test('shares are exact per column when columns hold different numbers of bins', () => {
  // 2048 bins on 1200 columns: some columns hold one bin, others two.
  const g = new PersistenceGrid(1200, 50, full);
  const carrier = Array.from({ length: 2048 }, () => -30);
  for (let k = 0; k < 5; k++) g.add(carrier, k, Infinity);
  for (const c of [0, 1, 2, 599, 1199]) expect(g.share(c, g.row(-30))).toBeCloseTo(1, 6);
});
