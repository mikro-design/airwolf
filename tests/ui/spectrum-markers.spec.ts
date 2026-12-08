import { test, expect, type Page } from '@playwright/test';

// Two tones on Wi-Fi channel 6 (LO 2437 MHz, 20 MS/s, 2048 bins):
// -30 dBFS at bin 1229 (2439.0020 MHz) and -50 dBFS at bin 614 (2432.9961 MHz).
const strong = 1229,
  weak = 614;
const bins = () =>
  Array.from({ length: 2048 }, (_, k) => (k === strong ? -30 : k === weak ? -50 : -100));

async function start(page: Page) {
  await page.addInitScript(() => {
    const state = { spectrum: (_: any) => {}, status: (_: any) => {}, config: null as any };
    (window as any).markersTest = state;
    window.radio = {
      info: async () => ({ available: true, details: 'Test receiver' }),
      start: async (config) => {
        state.config = config;
        state.status({ state: 'streaming', message: 'Live' });
      },
      stop: async () => state.status({ state: 'idle', message: 'Stopped' }),
      onPackets: () => () => {},
      onSpectrum: (fn) => {
        state.spectrum = fn;
        return () => {};
      },
      onStatus: (fn) => {
        state.status = fn;
        return () => {};
      },
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Wi-Fi', exact: true }).click();
  await page.getByLabel('Wi-Fi channel', { exact: true }).selectOption('2.4-6');
  await page.getByLabel('Sample rate', { exact: true }).selectOption('20');
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).markersTest.config))
    .toMatchObject({ frequency: 2437, sampleRate: 20 });
}

// Each frame is followed by two animation frames, so the plot has drawn it
// (and the waterfall has a row for it) before the next one arrives.
const send = (page: Page, values: number[]) =>
  page.evaluate(async (values) => {
    (window as any).markersTest.spectrum({
      frequencyHz: 2437e6,
      centerFrequencyHz: 2437e6,
      sampleRateHz: 20e6,
      bins: values,
      decoder: 'wifi',
      queueDroppedSamples: 0,
    });
    for (let k = 0; k < 2; k++) await new Promise((done) => requestAnimationFrame(done));
  }, values);

test('markers find peaks, read out level and delta, and leave click-to-tune alone', async ({
  page,
}) => {
  await start(page);
  await send(page, bins());
  const table = page.getByLabel('Spectrum markers');
  await expect(table).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next peak' })).toBeDisabled();

  // Peak puts M1 on the strongest tone.
  await page.getByRole('button', { name: 'Peak search', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody tr').first()).toContainText('M1');
  await expect(table.locator('tbody tr').first()).toContainText('2439.0020');
  await expect(table.locator('tbody tr').first()).toContainText('-30.0');

  // Next peak moves it down to the weaker tone.
  await page.getByRole('button', { name: 'Next peak' }).click();
  await expect(table.locator('tbody tr').first()).toContainText('2432.9961');
  await expect(table.locator('tbody tr').first()).toContainText('-50.0');

  // A right-click a little off the strong tone places M2 on it, with the
  // delta to M1 in frequency and level.
  const canvas = page.getByLabel(/^FFT spectrum and waterfall plot/);
  const box = (await canvas.boundingBox())!;
  const xOf = (mhz: number) => 45 + (box.width - 60) * (0.5 + (mhz - 2437) / 20);
  await canvas.click({ button: 'right', position: { x: xOf(2439.03), y: 40 } });
  await expect(table.locator('tbody tr')).toHaveCount(2);
  const m2 = table.locator('tbody tr').nth(1);
  await expect(m2).toContainText('M2');
  await expect(m2).toContainText('2439.0020');
  await expect(m2).toContainText('+6005.9 kHz · +20.0 dB');
  // The right-click did not retune.
  expect(await page.evaluate(() => (window as any).markersTest.config.frequency)).toBe(2437);

  // Max hold adds its column; the level follows the live trace.
  await page.getByRole('button', { name: 'Max hold' }).click();
  await expect(table.locator('thead')).toContainText('Max hold');
  // Three frames with the strong tone at -45 dBFS. Bins 95-109 (about 2428
  // MHz) carry a counter, -60 - n dBFS in frame n, read with the pointer
  // parked there, so each frame is drawn (a waterfall row) before the next.
  const cursor = page.getByLabel('Cursor readout');
  await canvas.hover({ position: { x: xOf(2427.98), y: 30 } });
  for (let n = 1; n <= 3; n++) {
    await send(
      page,
      bins().map((v, k) => (k === strong ? -45 : k >= 95 && k <= 109 ? -60 - n : v)),
    );
    await expect(cursor).toContainText(`MHz · ${(-60 - n).toFixed(1)} dBFS`);
  }
  await expect(m2).toContainText('-45.0');
  await expect(m2).toContainText('-30.0');

  // Hover readouts: spectrum level, and the waterfall row's age.
  await canvas.hover({ position: { x: xOf(2439.002), y: 30 } });
  // The pointer lands on whole pixels (about 16 kHz here): its frequency is
  // within a pixel of the tone, and the level is the strongest bin under it.
  const pixelMHz = 20 / (box.width - 60);
  const near = async () =>
    Math.abs(parseFloat((await cursor.textContent()) ?? '') - 2439.002) <= pixelMHz;
  await expect(cursor).toHaveText(/^\d+\.\d{3} MHz · -45\.0 dBFS$/);
  expect(await near()).toBe(true);
  // The newest waterfall row sits just below the spectrum (from 48% + 7 px);
  // rows share the waterfall's height, at most 90 of them.
  const top = box.height * 0.48 + 7,
    rowHeight = (box.height - 23 - top) / Math.min(90, Math.floor(box.height - 23 - top));
  // The pointer snaps to whole pixels: aim one pixel into the waterfall. The
  // three newest rows all hold the -45 dBFS frame.
  await canvas.hover({
    position: { x: xOf(2439.002), y: Math.ceil(top) + Math.min(1, rowHeight) },
  });
  await expect(cursor).toHaveText(/^\d+\.\d{3} MHz · -45\.0 dBFS · \d+\.\d s ago$/);
  expect(await near()).toBe(true);
  // Older rows, not yet received, show the frequency alone.
  await canvas.hover({ position: { x: xOf(2439.002), y: box.height - 26 } });
  await expect(cursor).toHaveText(/^\d+\.\d{3} MHz$/);
  await page.mouse.move(0, 0);
  await expect(cursor).toHaveCount(0);
  await expect(page.getByText('Click to tune · right-click for a marker')).toBeVisible();

  // Markers can be removed one by one or cleared; numbers are reused.
  await page.getByRole('button', { name: 'Remove M1' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  // Add marker takes the strongest peak without a marker, strongest first
  // (M2 holds the -45 dBFS tone): the -50 dBFS tone, reusing the free number
  // M1, then the -63 dBFS counter. With every peak marked it falls back to
  // the plot center, and with four markers it is disabled.
  const add = page.getByRole('button', { name: 'Add marker' });
  await add.click();
  await expect(table.locator('tbody tr').first()).toContainText('M1');
  await expect(table.locator('tbody tr').first()).toContainText('2432.9961');
  await add.click();
  await expect(table.locator('tbody tr').nth(2)).toContainText('M3');
  await expect(table.locator('tbody tr').nth(2)).toContainText('2427.9277');
  await add.click();
  await expect(table.locator('tbody tr').nth(3)).toContainText('M4');
  await expect(table.locator('tbody tr').nth(3)).toContainText('2437.0000');
  await expect(add).toBeDisabled();
  await page.getByRole('button', { name: 'Clear markers' }).click();
  await expect(table).toHaveCount(0);

  // A left click still tunes.
  await canvas.click({ position: { x: xOf(2439), y: 40 } });
  await expect
    .poll(() => page.evaluate(() => (window as any).markersTest.config.frequency))
    .not.toBe(2437);
});
