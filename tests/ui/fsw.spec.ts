import { test, expect } from '@playwright/test';

test('the FSW is chosen by address, connected, and started with its own settings', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = {
      spectrum: (_: any) => {},
      status: (_: any) => {},
      config: null as any,
      queries: [] as any[],
    };
    (window as any).fswTest = state;
    window.radio = {
      info: async (request) => {
        state.queries.push(request ?? null);
        if (request?.backend !== 'fsw') return { available: false, details: 'No HackRF' };
        if (request.uri !== '10.1.1.207')
          return { available: false, details: 'No answer from 10.0.0.9 on port 5025 (SCPI).' };
        return {
          available: true,
          details: 'R&S FSW-43 · serial 102323 · firmware 6.20SP1 · options B24,K149',
          fsw: { host: '10.1.1.207', serial: '102323', frequencyRange: '2 Hz – 43.5 GHz' },
        };
      },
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
  await page.getByLabel('Input source').selectOption('fsw');
  await expect(page.getByText('R&S FSW', { exact: true })).toBeVisible();
  const start = page.getByRole('button', { name: 'Start receiver', exact: true });
  // Nothing to start until the FSW answers.
  await expect(start).toBeDisabled();
  const address = page.getByLabel('FSW address');
  await address.fill('10.0.0.9');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'No answer' })).toBeVisible();
  await expect(start).toBeDisabled();
  await address.fill('10.1.1.207');
  await address.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'FSW-43' })).toBeVisible();
  await page.getByLabel('FSW reference level').fill('-40');
  await page.getByLabel('FSW capture length').selectOption('200');
  // HackRF gain controls do not apply to the FSW.
  await expect(page.getByLabel('LNA gain')).toHaveCount(0);

  await page.getByRole('button', { name: 'Wi-Fi', exact: true }).click();
  await page.getByLabel('Wi-Fi channel', { exact: true }).selectOption('2.4-6');
  await page.getByLabel('Sample rate', { exact: true }).selectOption('20');
  await start.click();
  await expect
    .poll(() => page.evaluate(() => (window as any).fswTest.config))
    .toMatchObject({
      backend: 'fsw',
      frequency: 2437,
      sampleRate: 20,
      decoder: 'wifi',
      fsw: { host: '10.1.1.207', referenceLevel: -40, captureMs: 200 },
    });
  const config = await page.evaluate(() => (window as any).fswTest.config);
  expect(config.iio).toBeUndefined();
  expect(config.serial).toBeUndefined();
  expect(config.amp).toBeUndefined();
  await expect(page.getByText('FSW RX')).toBeVisible();

  // The footer says how much of the air time the captures cover.
  await page.evaluate(() =>
    (window as any).fswTest.spectrum({
      frequencyHz: 2437e6,
      centerFrequencyHz: 2437e6,
      sampleRateHz: 20e6,
      bins: Array.from({ length: 2048 }, () => -80),
      samples: 10_000_000,
      sourceGapSamples: 7_000_000,
      firstSample: 9_000_000,
      endSample: 9_002_048,
      decoder: 'wifi',
      queueDroppedSamples: 0,
      displaySkipped: 0,
      packetQueueDrops: 0,
      decodedFrames: 0,
      syncCandidates: 0,
      crcFailures: 0,
      transportContinuity: 'unverified',
    }),
  );
  await expect(page.getByText(/captures cover 30% of air time/)).toBeVisible();
});

test('UWB is offered with the FSW and starts with a trigger level and short captures', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { config: null as any, status: (_: any) => {} };
    (window as any).fswTest = state;
    window.radio = {
      info: async (request) =>
        request?.backend === 'fsw'
          ? {
              available: true,
              details: 'R&S FSW-43 · serial 102323 · firmware 6.20SP1 · options B2001,K149',
              fsw: { host: '10.1.1.207', serial: '102323', frequencyRange: '2 Hz – 43.5 GHz' },
            }
          : { available: false, details: 'No HackRF' },
      start: async (config) => {
        state.config = config;
        state.status({ state: 'streaming', message: 'Live' });
      },
      stop: async () => state.status({ state: 'idle', message: 'Stopped' }),
      onPackets: () => () => {},
      onSpectrum: () => () => {},
      onStatus: (fn) => {
        state.status = fn;
        return () => {};
      },
    };
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'UWB', exact: true })).toHaveCount(0);
  await page.getByLabel('Input source').selectOption('fsw');
  await page.getByLabel('FSW address').fill('10.1.1.207');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'FSW-43' })).toBeVisible();
  await page.getByRole('button', { name: 'UWB', exact: true }).click();
  await expect(page.getByLabel('Sample rate', { exact: true })).toHaveValue('998.4');
  // Choosing UWB tunes to its default channel 5 (above the 6 GHz limit of
  // the other protocols) without a complaint.
  await expect(page.getByLabel('Center frequency MHz')).toHaveValue('6489.600');
  await expect(page.getByText(/Choose a frequency from/)).toHaveCount(0);
  await page.getByLabel('Decode channel', { exact: true }).selectOption('9');
  await page.getByLabel('FSW trigger level').fill('-45');
  await page.getByLabel('FSW capture length').selectOption('0.25');
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).fswTest.config))
    .toMatchObject({
      backend: 'fsw',
      frequency: 7987.2,
      sampleRate: 998.4,
      decoder: 'uwb',
      fsw: { host: '10.1.1.207', captureMs: 0.25, triggerLevel: -45 },
    });
});
