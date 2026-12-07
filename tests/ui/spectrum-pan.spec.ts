import { test, expect, type Page } from '@playwright/test';

// Zigbee channel 15 (2425 MHz) at 8 MS/s with the LO offset to 2427 MHz: the
// channel-centred view shows 2423-2427 MHz, but the receiver samples
// 2423-2431 MHz. A -30 dBFS tone at 2428.5 MHz (bin 1408) lies outside the
// centred view; panning must reach it without retuning.
const lo = 2427,
  toneBin = 1408;

async function start(page: Page) {
  await page.addInitScript(() => {
    const state = { spectrum: (_: any) => {}, status: (_: any) => {}, configs: [] as any[] };
    (window as any).panTest = state;
    window.radio = {
      info: async () => ({ available: true, details: 'Test receiver' }),
      start: async (config) => {
        state.configs.push(config);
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
  await page.getByRole('button', { name: 'Zigbee', exact: true }).click();
  await page.getByLabel('Sample rate', { exact: true }).selectOption('8');
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).panTest.configs.length)).toBe(1);
}
const send = (page: Page) =>
  page.evaluate(
    async ({ lo, toneBin }) => {
      (window as any).panTest.spectrum({
        frequencyHz: 2425e6,
        centerFrequencyHz: lo * 1e6,
        sampleRateHz: 8e6,
        bins: Array.from({ length: 2048 }, (_, k) => (k === toneBin ? -30 : -100)),
        decoder: 'zigbee',
        queueDroppedSamples: 0,
      });
      for (let k = 0; k < 2; k++) await new Promise((done) => requestAnimationFrame(done));
    },
    { lo, toneBin },
  );

test('drag pans across the sampled band and the wheel zooms, without retuning', async ({
  page,
}) => {
  await start(page);
  await send(page);
  const canvas = page.getByLabel(/^FFT spectrum and waterfall plot/);
  const box = (await canvas.boundingBox())!;
  const y = box.y + 60;
  const span = page.getByLabel('Displayed spectrum span');
  const frequency = page.getByLabel('Center frequency MHz');
  await expect(frequency).toHaveValue('2425.000');

  // Centred: the tone at 2428.5 MHz is off screen, so Peak finds nothing there.
  await page.getByRole('button', { name: 'Peak search', exact: true }).click();
  await expect(page.locator('.spectrum-marker-table', { hasText: '2428.5' })).toHaveCount(0);
  const clear = page.getByRole('button', { name: 'Clear markers' });
  if (await clear.count()) await clear.click();

  // Drag left: the view moves up in frequency, clamped at the band edge
  // (2431 - 4/2 = 2429 MHz), and the receiver is not retuned.
  // Two drags, each about 70% of the plot: the second runs into the edge.
  for (let k = 0; k < 2; k++) {
    await page.mouse.move(box.x + box.width * 0.8, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4, y, { steps: 6 });
    await page.mouse.move(box.x + box.width * 0.1, y, { steps: 6 });
    await page.mouse.up();
  }
  await expect(page.getByLabel('Panned view')).toContainText('Plot center 2429.000 MHz');
  await expect(frequency).toHaveValue('2425.000');
  expect(await page.evaluate(() => (window as any).panTest.configs.length)).toBe(1);
  await send(page);
  await page.getByRole('button', { name: 'Peak search', exact: true }).click();
  await expect(page.getByLabel('Spectrum markers')).toContainText('2428.5');
  await page.getByRole('button', { name: 'Clear markers' }).click();

  // Wheel up zooms in one step around the cursor; down zooms back out.
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.wheel(0, -100);
  await expect(span).toHaveValue('2');
  await page.mouse.wheel(0, 100);
  await expect(span).toHaveValue('1');
  expect(await page.evaluate(() => (window as any).panTest.configs.length)).toBe(1);

  // Re-centre returns to the channel; a plain click still tunes.
  await page.getByRole('button', { name: 'Re-centre' }).click();
  await expect(page.getByLabel('Panned view')).toHaveCount(0);
  await canvas.click({ position: { x: box.width / 2, y: 60 } });
  await expect.poll(() => page.evaluate(() => (window as any).panTest.configs.length)).toBe(2);
  // Retuning re-centres the view.
  await expect(page.getByLabel('Panned view')).toHaveCount(0);
});
