import { expect, test } from '@playwright/test';
test('Pluto has separate native receiver controls and preserves its settings into capture and forensics', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const states = new Set<(s: any) => void>();
    (window as any).plutoStarts = [];
    window.radio = {
      info: async (request) =>
        request?.uri
          ? {
              available: true,
              details: 'Pluto test receiver',
              iio: {
                uri: request.uri,
                adcBits: 12,
                channels: 2,
                frequencyRange: '',
                sampleRateRange: '',
                gainRange: '',
                bandwidthRange: '',
              },
            }
          : request
            ? {
                available: false,
                details: 'Select a receiver',
                iioDevices: [{ uri: 'usb:1.2.3', description: 'Test Pluto' }],
              }
            : { available: true, details: 'Test HackRF', serials: ['1234'] },
      start: async (config) => {
        (window as any).plutoStarts.push(config);
        for (const f of states) f({ state: 'streaming', message: 'Live' });
      },
      stop: async () => {
        for (const f of states) f({ state: 'idle', message: 'Stopped' });
      },
      onStatus: (fn) => {
        states.add(fn);
        return () => states.delete(fn);
      },
      onSpectrum: () => () => {},
      onPackets: () => () => {},
      onSweep: () => () => {},
    };
  });
  await page.goto('/');
  await page.getByLabel('Input source').selectOption('pluto');
  // The Pluto on USB is found and connected without typing an address.
  await expect(page.getByLabel('Pluto receiver URI')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Pluto test receiver' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start receiver', exact: true })).toBeEnabled();
  await expect(page.getByLabel('LNA gain')).toHaveCount(0);
  await expect(page.getByLabel('VGA gain')).toHaveCount(0);
  await page.getByLabel('Pluto RX input').selectOption('1');
  await page.getByLabel('Pluto RX gain').fill('35');
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).plutoStarts.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).plutoStarts[0])).toMatchObject({
    backend: 'pluto',
    iio: { uri: 'usb:1.2.3', channel: 1, gain: 35, adcBits: 12 },
  });
  await page.getByRole('button', { name: 'Stop receiver', exact: true }).click();
  await page.getByLabel('Input source').selectOption('demo');
  await page.getByLabel('Input source').selectOption('pluto');
  await expect(page.getByLabel('Pluto RX input')).toHaveValue('1');
  await expect(page.getByRole('button', { name: 'Start receiver', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'BLE', exact: true }).click();
  await expect(page.getByLabel('Follow new connection')).toHaveCount(0);
  await page.getByRole('button', { name: 'Discovery', exact: true }).click();
  await page.getByRole('button', { name: 'Start scan', exact: true }).click();
  // Find signals steps the Pluto through the bands at one manual gain, on the
  // chosen receiver and RX input.
  await expect
    .poll(() => page.evaluate(() => (window as any).plutoStarts.at(-1)))
    .toMatchObject({
      backend: 'pluto',
      decoder: 'none',
      sampleRate: 20,
      iio: { uri: 'usb:1.2.3', channel: 1, gain: 55, gainMode: 'manual' },
    });
  expect(
    await page.evaluate(() => (window as any).plutoStarts.at(-1).sweep.length),
  ).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Stop scan', exact: true }).first().click();
});

test('a late Pluto capability query cannot replace the selected HackRF device', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    (window as any).finishPluto = () => {};
    window.radio = {
      info: async (request) =>
        request?.backend === 'pluto'
          ? new Promise((resolve) => {
              (window as any).finishPluto = () =>
                resolve({
                  available: true,
                  details: 'Old Pluto',
                  iio: { uri: request.uri, channels: 2, adcBits: 12 },
                } as any);
            })
          : { available: true, details: 'Current HackRF', serials: ['aaaa', 'bbbb'] },
      start: async () => {},
      stop: async () => {},
      onStatus: () => () => {},
      onSpectrum: () => () => {},
      onPackets: () => () => {},
    };
  });
  await page.goto('/');
  // Choosing the Pluto starts a USB scan that answers only later.
  await page.getByLabel('Input source').selectOption('pluto');
  await page.getByLabel('Input source').selectOption('live');
  await expect(page.getByLabel('HackRF device').locator('option')).toHaveCount(3);
  await page.evaluate(() => (window as any).finishPluto());
  await expect(page.getByLabel('HackRF device').locator('option')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Start receiver', exact: true })).toBeDisabled();
});

test('the Pluto is found on USB each time: none, several, or replugged at a new address', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = {
      devices: [] as { uri: string; description: string }[],
      probes: [] as string[],
      scans: 0,
    };
    (window as any).usbPlutos = state;
    window.radio = {
      info: async (request) =>
        request?.backend === 'pluto'
          ? request.uri
            ? (state.probes.push(request.uri),
              {
                available: true,
                details: `Pluto at ${request.uri}`,
                iio: { uri: request.uri, adcBits: 12, channels: 1 },
              } as any)
            : // Network receivers are never offered.
              (state.scans++,
              {
                available: false,
                details: 'Select a receiver',
                iioDevices: [...state.devices, { uri: 'ip:192.0.2.10', description: 'Network' }],
              })
          : { available: true, details: 'Test HackRF', serials: ['1234'] },
      start: async () => {},
      stop: async () => {},
      onStatus: () => () => {},
      onSpectrum: () => () => {},
      onPackets: () => () => {},
    };
  });
  await page.goto('/');
  const start = page.getByRole('button', { name: 'Start receiver', exact: true });
  await page.getByLabel('Input source').selectOption('pluto');
  await expect(page.getByRole('status').filter({ hasText: 'No Pluto found on USB' })).toBeVisible();
  await expect(start).toBeDisabled();
  // Plugged in: found and connected within a few seconds, nothing pressed.
  await page.evaluate(() => {
    (window as any).usbPlutos.devices = [{ uri: 'usb:1.2.5', description: 'Pluto A' }];
  });
  await expect(page.getByRole('status').filter({ hasText: 'Pluto at usb:1.2.5' })).toBeVisible({
    timeout: 8000,
  });
  await expect(start).toBeEnabled();
  // Connected: no more background scans.
  const scans = await page.evaluate(() => (window as any).usbPlutos.scans);
  await page.waitForTimeout(4000);
  expect(await page.evaluate(() => (window as any).usbPlutos.scans)).toBe(scans);
  // Rescan USB still works on demand.
  await page.getByRole('button', { name: 'Rescan USB' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).usbPlutos.scans)).toBe(scans + 1);
  await expect(page.getByRole('status').filter({ hasText: 'Pluto at usb:1.2.5' })).toBeVisible();
  // Replugged at a new USB address: reopening the panel finds it there.
  await page.evaluate(() => {
    (window as any).usbPlutos.devices = [{ uri: 'usb:1.7.5', description: 'Pluto A' }];
  });
  await page.getByLabel('Input source').selectOption('demo');
  await expect(page.locator('.pluto-settings')).toHaveCount(0);
  await page.getByLabel('Input source').selectOption('pluto');
  await expect(page.getByRole('status').filter({ hasText: 'Pluto at usb:1.7.5' })).toBeVisible();
  // Two plugged in: the last one used is kept; the other can be chosen.
  await page.evaluate(() => {
    (window as any).usbPlutos.devices = [
      { uri: 'usb:1.7.5', description: 'Pluto A' },
      { uri: 'usb:1.9.5', description: 'Pluto B' },
    ];
  });
  await page.getByRole('button', { name: 'Rescan USB' }).click();
  await expect(page.getByLabel('Pluto on USB')).toHaveValue('usb:1.7.5');
  await expect(page.getByLabel('Pluto on USB').locator('option')).toHaveCount(3);
  await page.getByLabel('Pluto on USB').selectOption('usb:1.9.5');
  await expect(page.getByRole('status').filter({ hasText: 'Pluto at usb:1.9.5' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).usbPlutos.probes.some((u: string) => u.startsWith('ip:')),
    ),
  ).toBe(false);
});
