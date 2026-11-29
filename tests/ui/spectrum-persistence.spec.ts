import { test, expect, type Page } from '@playwright/test';

// Wi-Fi channel 6 (LO 2437 MHz, 20 MS/s, 2048 bins). A steady carrier at
// -30 dBFS on bins 1220-1238 (about 2438.9-2439.1 MHz) and a burst at -50
// dBFS on bins 600-628 (about 2432.9-2433.1 MHz) in 2 of the 8 frames.
// Bins 95-109 (about 2428 MHz) carry a frame counter, -60 - n dBFS in frame
// n, so the test can see each frame drawn before sending the next.
const counterMHz = 2427.98;
const frame = (n: number, burst: boolean) =>
  Array.from({ length: 2048 }, (_, k) =>
    k >= 1220 && k <= 1238
      ? -30
      : burst && k >= 600 && k <= 628
        ? -50
        : k >= 95 && k <= 109
          ? -60 - n
          : -100,
  );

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

test('persistence shows how often each level occurs, and forgets on clear', async ({ page }) => {
  await start(page);
  await send(page, frame(0, false));
  const toggle = page.getByRole('button', { name: 'Persistence', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  // Infinite decay makes the shares exact.
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByLabel('Persistence decay').selectOption('Infinity');
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByRole('button', { name: 'Expand spectrum' }).click();
  // A resize starts a new grid: let the expanded layout settle first.
  const canvasHeight = async () =>
    (await page.getByLabel(/^FFT spectrum and waterfall plot/).boundingBox())?.height;
  await expect.poll(canvasHeight).toBeGreaterThan(300);
  let settled = await canvasHeight();
  await expect
    .poll(async () => {
      const now = await canvasHeight();
      const same = now === settled;
      settled = now;
      return same;
    })
    .toBe(true);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const canvas = page.getByLabel(/^FFT spectrum and waterfall plot/);
  const box = (await canvas.boundingBox())!;
  const xOf = (mhz: number) => 45 + (box.width - 60) * (0.5 + (mhz - 2437) / 20);
  // Default axis: reference -20 dBFS, 80 dB range over 12 .. 48% - 10 px.
  const plotH = box.height * 0.48,
    yOf = (db: number) => 12 + ((-20 - db) / 80) * (plotH - 22);
  const cursor = page.getByLabel('Cursor readout');
  // Enabling starts from the current spectrum (frame 0); frames 2 and 6 of
  // 0-7 carry the burst. Each is confirmed drawn through the counter.
  await canvas.hover({ position: { x: xOf(counterMHz), y: yOf(-25) } });
  await expect(cursor).toContainText('MHz · -60.0 dBFS');
  for (let n = 1; n < 8; n++) {
    await send(page, frame(n, n === 2 || n === 6));
    await expect(cursor).toContainText(`MHz · ${(-60 - n).toFixed(1)} dBFS`);
  }
  // A level row is a little under one pixel tall here: read every quarter
  // pixel around the level so no row is stepped over.
  const readAround = async (mhz: number, db: number) => {
    const seen: string[] = [];
    for (let dy = -2; dy <= 2; dy += 0.25) {
      await canvas.hover({ position: { x: xOf(mhz), y: yOf(db) + dy } });
      await expect(cursor).toContainText('MHz');
      seen.push((await cursor.textContent()) ?? '');
    }
    return seen;
  };
  const carrier = await readAround(2439, -30);
  expect(carrier.some((t) => / -30 dBFS seen 100%$/.test(t))).toBe(true);
  const burst = await readAround(2433, -50);
  expect(burst.some((t) => / -50 dBFS seen 25%$/.test(t))).toBe(true);
  // The floor under the burst: the other 6 of 8 frames.
  expect((await readAround(2433, -100)).some((t) => / -100 dBFS seen 75%$/.test(t))).toBe(true);

  // Clear traces forgets the history; turning persistence off removes the readout.
  await page.getByRole('button', { name: 'Restore spectrum size' }).click();
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByRole('button', { name: 'Clear traces' }).click();
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByRole('button', { name: 'Expand spectrum' }).click();
  // The burst was only in history: forgotten. The carrier is in the current
  // spectrum, from which a cleared (or resized) grid starts again.
  expect((await readAround(2433, -50)).every((t) => / seen 0%$/.test(t))).toBe(true);
  expect((await readAround(2439, -30)).some((t) => / -30 dBFS seen 100%$/.test(t))).toBe(true);
  await toggle.click();
  await canvas.hover({ position: { x: xOf(2439), y: yOf(-30) } });
  await expect(cursor).toContainText('MHz');
  await expect(cursor).not.toContainText('seen');
});
