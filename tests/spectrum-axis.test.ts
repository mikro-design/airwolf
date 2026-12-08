import { expect, test } from 'vitest';
import { levelLabelStep } from '../src/components/spectrum/draw';

// Labels are 10 px tall; the five level lines sit (plotH - 22) / 4 apart.
test('level labels thin out instead of overlapping on a short spectrum', () => {
  for (let plotH = 0; plotH <= 400; plotH++) {
    const step = levelLabelStep(plotH);
    expect([1, 2, 4, 5]).toContain(step);
    // With step 5 only the top label is drawn; otherwise adjacent labels are 13 px apart.
    if (step < 5) expect(((plotH - 22) / 4) * step).toBeGreaterThanOrEqual(13);
  }
  expect(levelLabelStep(500)).toBe(1);
  expect(levelLabelStep(40)).toBe(4);
  expect(levelLabelStep(30)).toBe(5);
});
