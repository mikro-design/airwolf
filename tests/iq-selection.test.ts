import { expect, test } from 'vitest';
import {
  moveEdge,
  packetSpan,
  sampleAtFraction,
  viewForRange,
  zoomView,
} from '../src/lib/iq-selection';
import type { NativePacket } from '../src/lib/types';

const packet = (firstSample: number, endSample: number) =>
  ({ firstSample, endSample }) as NativePacket;

test('a selected frame keeps the view when it is visible and not tiny', () => {
  const view: [number, number] = [0, 10_000];
  expect(viewForRange([1000, 2000], view, 10_000, 8e6)).toBe(view);
  // Too small to see: five times the range, at least 1 ms, around it.
  expect(viewForRange([5000, 5010], view, 100_000, 8e6)).toEqual([1005, 9005]);
  // Outside the view, clamped to the take.
  expect(viewForRange([99_000, 99_900], view, 100_000, 8e6)).toEqual([92_000, 100_000]);
});

test('packet spans, edges, zoom and snapping stay inside the take', () => {
  expect(packetSpan(packet(50, 300), 100, 350)).toEqual([0, 350]);
  expect(moveEdge([100, 200], 0, 250, 1000)).toEqual([199, 200]);
  expect(moveEdge([100, 200], 1, 50, 1000)).toEqual([100, 101]);
  expect(zoomView([0, 1000], 0.5, 900, 1000)).toEqual([500, 1000]);
  expect(zoomView([0, 20], 0.1, 10, 1000)).toEqual([2, 18]);
  // 8 px of a 100 px timeline over 1000 samples is 80 samples.
  expect(sampleAtFraction([0, 1000], 0.5, 100, [packet(540, 600)])).toBe(540);
  expect(sampleAtFraction([0, 1000], 0.5, 100, [packet(590, 600)])).toBe(500);
  expect(sampleAtFraction([0, 1000], 0.5, 100, null)).toBe(500);
});
