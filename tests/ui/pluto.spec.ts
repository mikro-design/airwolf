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
  // Connected and idle: USB is still checked (to notice an unplug), but a
  // Pluto still at its address is not probed again.
  const probes = await page.evaluate(() => (window as any).usbPlutos.probes.length);
  const scans = await page.evaluate(() => (window as any).usbPlutos.scans);
  await page.waitForTimeout(4000);
  expect(await page.evaluate(() => (window as any).usbPlutos.scans)).toBeGreaterThan(scans);
  expect(await page.evaluate(() => (window as any).usbPlutos.probes.length)).toBe(probes);
  // Rescan USB still works on demand.
  const before = await page.evaluate(() => (window as any).usbPlutos.scans);
  await page.getByRole('button', { name: 'Rescan USB' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).usbPlutos.scans))
    .toBeGreaterThan(before);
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
  // Unplugged while idle: noticed without pressing anything, and Start is off.
  await page.evaluate(() => {
    (window as any).usbPlutos.devices = [];
  });
  await expect(page.getByRole('status').filter({ hasText: 'No Pluto found on USB' })).toBeVisible({
    timeout: 8000,
  });
  await expect(start).toBeDisabled();
  // Plugged back in at another address: connected again by itself.
  await page.evaluate(() => {
    (window as any).usbPlutos.devices = [{ uri: 'usb:1.11.5', description: 'Pluto B' }];
  });
  await expect(page.getByRole('status').filter({ hasText: 'Pluto at usb:1.11.5' })).toBeVisible({
    timeout: 8000,
  });
  await expect(start).toBeEnabled();
});

test('an unplugged Pluto is waited for, and a replugged one is used at its new address', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = {
      starts: [] as any[],
      stops: 0,
      options: [] as any[],
      status: (_: any) => {},
    };
    (window as any).hotplug = state;
    window.radio = {
      info: async (request) =>
        request?.uri
          ? ({
              available: true,
              details: `Pluto at ${request.uri}`,
              iio: { uri: request.uri, adcBits: 12, channels: 1, serial: '03df6482331f' },
            } as any)
          : {
              available: false,
              details: 'Select a receiver',
              iioDevices: [{ uri: 'usb:1.2.5', description: 'Pluto, serial=03df6482331f' }],
            },
      start: async (config, options) => {
        state.starts.push(config);
        state.options.push(options);
        state.status({ state: 'streaming', message: 'Live' });
      },
      stop: async () => {
        state.stops++;
        state.status({ state: 'idle', message: 'Stopped' });
      },
      onStatus: (fn) => {
        state.status = fn;
        return () => {};
      },
      onSpectrum: () => () => {},
      onPackets: () => () => {},
    };
  });
  await page.goto('/');
  await page.getByLabel('Input source').selectOption('pluto');
  await expect(page.getByRole('status').filter({ hasText: 'Pluto at usb:1.2.5' })).toBeVisible();
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).hotplug.starts.length)).toBe(1);
  // Switching the input source to the Pluto stopped the previous one.
  await page.evaluate(() => ((window as any).hotplug.stops = 0));
  // The person's reception asks to resume after a replug, and names the Pluto.
  expect(await page.evaluate(() => (window as any).hotplug.options[0])).toEqual({
    reconnect: true,
  });
  expect(await page.evaluate(() => (window as any).hotplug.starts[0].iio.serial)).toBe(
    '03df6482331f',
  );
  // Unplugged: the main process waits for it; the status says so and Stop is offered.
  await page.evaluate(() =>
    (window as any).hotplug.status({
      state: 'starting',
      waitingForDevice: true,
      message: 'Pluto not found on USB · plug it in: reception resumes by itself',
    }),
  );
  await expect(page.locator('.status-message')).toContainText('Pluto not found on USB');
  await expect(page.getByRole('button', { name: 'Stop receiver', exact: true })).toBeVisible();
  // Back at a new address: the receiver resumed there; the settings follow
  // without the renderer starting it a second time.
  await page.evaluate(() => {
    const h = (window as any).hotplug;
    h.status({ state: 'starting', message: 'Pluto found again', iioUri: 'usb:1.8.5' });
    h.status({ state: 'streaming', message: 'Live' });
  });
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as any).hotplug.starts.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).hotplug.stops)).toBe(0);
  // A later setting change restarts on the new address.
  await page.getByLabel('Pluto RX gain').fill('41');
  await expect.poll(() => page.evaluate(() => (window as any).hotplug.starts.length)).toBe(2);
  expect(await page.evaluate(() => (window as any).hotplug.starts[1].iio.uri)).toBe('usb:1.8.5');
});
