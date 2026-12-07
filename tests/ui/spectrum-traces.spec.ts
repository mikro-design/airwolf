import { test, expect, type Page } from '@playwright/test';

// Wi-Fi channel 6 (LO 2437 MHz, 20 MS/s, 2048 bins): a -90 dBFS floor and
// a Hann-shaped tone at bin 1229 (peak at `level`, neighbours -6.02 dB), so
// channel power reads the tone's own power. Bins 95-109 carry a frame
// counter (-80 - n dBFS, 0.01% of the power, so it does not widen the 99%
// occupied bandwidth) to confirm each frame is drawn.
const db = (p: number) => 10 * Math.log10(p);
const frame = (n: number, level: number) =>
  Array.from({ length: 2048 }, (_, k) =>
    k === 1229
      ? level
      : k === 1228 || k === 1230
        ? level + db(0.25)
        : k >= 95 && k <= 109
          ? -80 - n
          : -90,
  );
// The whole 20 MHz guide band: the tone (1.5 x its power before the ENBW
// correction), 15 counter bins and 2030 floor bins, divided by 1.5.
const expectedPower = (n: number, level: number) =>
  db((1.5 * 10 ** (level / 10) + 15 * 10 ** ((-80 - n) / 10) + 2030 * 1e-9) / 1.5);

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

test('min hold, average trace and channel power', async ({ page }) => {
  await start(page);
  await send(page, frame(0, -30));
  const canvas = page.getByLabel(/^FFT spectrum and waterfall plot/);
  const box = (await canvas.boundingBox())!;
  const xOf = (mhz: number) => 45 + (box.width - 60) * (0.5 + (mhz - 2437) / 20);
  const cursor = page.getByLabel('Cursor readout');
  const sendConfirmed = async (n: number, level: number) => {
    await send(page, frame(n, level));
    await expect(cursor).toContainText(`MHz · ${(-80 - n).toFixed(1)} dBFS`);
  };

  // A marker on the tone, then the three options from Display settings.
  await page.getByRole('button', { name: 'Peak search', exact: true }).click();
  const m1 = page.getByLabel('Spectrum markers').locator('tbody tr').first();
  await expect(m1).toContainText('-30.0');
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByLabel('Min hold').check();
  await page.getByLabel('Average trace').check();
  await page.getByLabel('Channel power', { exact: true }).check();
  await page.getByRole('button', { name: 'Display settings' }).click();
  const head = page.getByLabel('Spectrum markers').locator('thead');
  await expect(head).toContainText('Min hold');
  await expect(head).toContainText('Average');

  const power = page.getByLabel('Channel power readout');
  await expect(power).toHaveText(
    `Channel power ${expectedPower(0, -30).toFixed(1)} dBFS in 20.00 MHz · 99% OBW 0.029 MHz · peak detector`,
  );

  // The tone drops 10 dB: min hold follows it down, the average moves 1/16
  // of the way in linear power, and channel power follows the live trace.
  await canvas.hover({ position: { x: xOf(2427.98), y: 30 } });
  await sendConfirmed(1, -40);
  await expect(m1).toContainText('-40.0');
  const cells = m1.locator('td');
  // Marker, MHz, dBFS, Min hold, Average, delta, remove.
  await expect(cells.nth(3)).toHaveText('-40.0');
  await expect(cells.nth(4)).toHaveText(db((15 / 16) * 1e-3 + (1 / 16) * 1e-4).toFixed(1));
  await expect(power).toContainText(`Channel power ${expectedPower(1, -40).toFixed(1)} dBFS`);
  // It rises again: min hold keeps -40.
  await sendConfirmed(2, -30);
  await expect(cells.nth(2)).toHaveText('-30.0');
  await expect(cells.nth(3)).toHaveText('-40.0');

  // Clear traces restarts min hold and the average from the current trace.
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByRole('button', { name: 'Clear traces' }).click();
  await page.getByRole('button', { name: 'Display settings' }).click();
  await expect(cells.nth(3)).toHaveText('-30.0');
  await expect(cells.nth(4)).toHaveText('-30.0');

  // Off again: no columns, no readout.
  await page.getByRole('button', { name: 'Display settings' }).click();
  await page.getByLabel('Min hold').uncheck();
  await page.getByLabel('Average trace').uncheck();
  await page.getByLabel('Channel power', { exact: true }).uncheck();
  await expect(head).not.toContainText('Min hold');
  await expect(head).not.toContainText('Average');
  await expect(power).toHaveCount(0);
});
