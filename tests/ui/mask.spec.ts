import { test, expect, type Page } from '@playwright/test';

// The mask trigger controls send the receiver the mask the user set, and
// draw it on the plot: a flat level over the displayed span, or the Max hold
// trace plus a margin. Disarming restarts without it.
async function start(page: Page) {
  await page.addInitScript(() => {
    const state = {
      spectrum: (_: any) => {},
      status: (_: any) => {},
      config: null as any,
      starts: 0,
      maskStrokes: 0,
    };
    (window as any).maskTest = state;
    const proto = CanvasRenderingContext2D.prototype,
      stroke = proto.stroke;
    proto.stroke = function (...args: any[]) {
      if (
        String(this.strokeStyle).startsWith('rgba(255, 122, 108') &&
        this.getLineDash().join(',') === '5,3'
      )
        state.maskStrokes++;
      return Reflect.apply(stroke, this, args);
    };
    window.radio = {
      info: async () => ({ available: true, details: 'Test receiver' }),
      start: async (config) => {
        state.config = config;
        state.starts++;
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
    .poll(() => page.evaluate(() => (window as any).maskTest.config))
    .toMatchObject({ frequency: 2437, sampleRate: 20 });
}
const send = (page: Page, values: number[]) =>
  page.evaluate(async (values) => {
    (window as any).maskTest.spectrum({
      frequencyHz: 2437e6,
      centerFrequencyHz: 2437e6,
      sampleRateHz: 20e6,
      bins: values,
      decoder: 'wifi',
      queueDroppedSamples: 0,
    });
    for (let k = 0; k < 2; k++) await new Promise((done) => requestAnimationFrame(done));
  }, values);
const config = (page: Page) => page.evaluate(() => (window as any).maskTest.config);

test('arming a flat or learned mask restarts the receiver with it', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Mask trigger', exact: true }).click();
  const group = page.getByRole('group', { name: 'Mask trigger' });
  await group.getByLabel('Mask level dBFS').fill('-35');
  await group.getByLabel('Mask pre-trigger ms').fill('10');
  await group.getByLabel('Mask post-trigger ms').fill('40');
  await group.getByRole('button', { name: 'Arm mask' }).click();
  await expect
    .poll(() => config(page))
    .toMatchObject({
      frequency: 2437,
      mask: { preMs: 10, postMs: 40 },
    });
  const flat = (await config(page)).mask.points;
  expect(flat).toHaveLength(2);
  expect(flat[0][1]).toBe(-35);
  expect(flat[1][1]).toBe(-35);
  // Over the displayed span, centred on the channel.
  expect((flat[0][0] + flat[1][0]) / 2).toBe(2437e6);
  await expect(page.getByRole('status', { name: 'Mask trigger status' })).toHaveText(
    'Mask armed · 0 takes',
  );
  await send(page, new Array(2048).fill(-90));
  await expect
    .poll(() => page.evaluate(() => (window as any).maskTest.maskStrokes))
    .toBeGreaterThan(0);

  await group.getByRole('button', { name: 'Disarm mask' }).click();
  await expect.poll(async () => (await config(page)).mask).toBeUndefined();

  // Learning needs Max hold.
  await group.getByLabel('Mask shape').selectOption('learn');
  await group.getByRole('button', { name: 'Arm mask' }).click();
  await expect(group.getByRole('alert')).toContainText('Max hold');
  await page.getByRole('button', { name: 'Max hold' }).click();
  const held = Array.from({ length: 2048 }, (_, k) => (k === 1229 ? -20 : -90));
  await send(page, held);
  await group.getByLabel('Mask margin dB').fill('8');
  await group.getByRole('button', { name: 'Arm mask' }).click();
  await expect.poll(async () => (await config(page)).mask?.points.length).toBeGreaterThan(100);
  const learned: [number, number][] = (await config(page)).mask.points;
  // Over the whole sampled band, 8 dB over the held trace.
  expect(learned[0][0]).toBe(2427e6);
  expect(learned.at(-1)![0]).toBe(2447e6 - Math.round(20e6 / 2048));
  expect(Math.max(...learned.map((p) => p[1]))).toBe(-12);
  expect(Math.min(...learned.map((p) => p[1]))).toBe(-82);
});

test('following receivers cannot arm a mask', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'BLE', exact: true }).click();
  await page.getByLabel('Decode channel', { exact: true }).selectOption('37');
  await page.getByLabel('Follow new connection', { exact: true }).check();
  await page.getByRole('button', { name: 'Mask trigger', exact: true }).click();
  const group = page.getByRole('group', { name: 'Mask trigger' });
  await expect(group.getByRole('button', { name: 'Arm mask' })).toBeDisabled();
  await expect(group.getByRole('alert')).toContainText('fixed tuning');
});
