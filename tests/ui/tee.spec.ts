import { expect, test } from '@playwright/test';

test('the Data tee panel turns the tee on and off and shows the socket and MCP command', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = {
      enabled: false,
      path: '/Users/me/Library/Application Support/Airwolf/tee/airwolf.sock',
      clients: 0,
      error: null as string | null,
      mcp: {
        command: '/Applications/Airwolf.app/Contents/MacOS/Airwolf',
        args: ['/Applications/Airwolf.app/Contents/Resources/app.asar/electron/mcp.cjs'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    };
    // Like the main process: every change goes to every listener.
    const listeners = new Set<(s: unknown) => void>();
    const notify = (extra = {}) => listeners.forEach((fn) => fn({ ...state, ...extra }));
    let refuse = true;
    (window as any).tee = {
      state: async () => ({ ...state }),
      enable: async () => {
        // The first attempt fails the way a second Airwolf instance would.
        if (refuse) {
          refuse = false;
          return { ...state, error: 'Another Airwolf is already serving the data tee' };
        }
        state.enabled = true;
        state.error = null;
        notify();
        setTimeout(() => notify({ clients: 2 }), 50);
        return { ...state };
      },
      disable: async () => {
        state.enabled = false;
        notify();
        return { ...state };
      },
      finding: async () => {},
      onState: (fn: (s: unknown) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  });
  await page.goto('/');
  const nav = page.getByRole('button', { name: /^Data tee/ });
  await expect(nav).toContainText('Off');
  await nav.click();
  const dialog = page.getByRole('dialog', { name: 'Data tee' });
  const toggle = dialog.getByRole('checkbox', { name: 'Data tee' });
  await expect(dialog.getByLabel('Tee socket')).toHaveText(/tee\/airwolf\.sock$/);
  await expect(dialog.getByLabel('MCP command')).toHaveText(
    'claude mcp add airwolf -e ELECTRON_RUN_AS_NODE=1 -- /Applications/Airwolf.app/Contents/MacOS/Airwolf /Applications/Airwolf.app/Contents/Resources/app.asar/electron/mcp.cjs',
  );
  await toggle.click();
  await expect(dialog.getByRole('alert')).toHaveText(/already serving/);
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(dialog.getByText('· on · 2 clients connected')).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(nav).toContainText('On');
  await nav.click();
  await page.getByRole('dialog', { name: 'Data tee' }).getByRole('checkbox').click();
  await page.getByRole('button', { name: 'Close data tee' }).click();
  await expect(nav).toContainText('Off');
});

test('paths with spaces are quoted in the MCP command', async () => {
  const { claudeMcpCommand } = await import('../../src/components/DataTee');
  expect(
    claudeMcpCommand({
      command: '/Apps/My Airwolf.app/Airwolf',
      args: ["/x/it's/mcp.cjs"],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }),
  ).toBe(
    "claude mcp add airwolf -e ELECTRON_RUN_AS_NODE=1 -- '/Apps/My Airwolf.app/Airwolf' '/x/it'\\''s/mcp.cjs'",
  );
});

// A desktop bridge with a fake radio and the tee's control channel.
const desktopWithTee = () => {
  const capture = {
    status: (_s: any) => {},
    starts: [] as any[],
    control: null as null | ((r: any) => Promise<unknown>),
    allowed: [] as boolean[],
  };
  (window as any).capture = capture;
  (window as any).radio = {
    info: async () => ({ available: true, details: 'Test board' }),
    start: async (config: any) => {
      capture.starts.push(config);
      capture.status({ state: 'streaming', message: 'Live' });
    },
    stop: async () => capture.status({ state: 'idle', message: 'Stopped' }),
    onSpectrum: () => () => {},
    onSweep: () => () => {},
    onPackets: () => () => {},
    onStatus: (fn: any) => {
      capture.status = fn;
      return () => {};
    },
  };
  const state = {
    enabled: true,
    path: '/tmp/airwolf.sock',
    clients: 1,
    error: null,
    control: false,
  };
  (window as any).tee = {
    state: async () => ({ ...state }),
    enable: async () => ({ ...state }),
    disable: async () => ({ ...state }),
    finding: async () => {},
    onState: () => () => {},
    allowControl: async (allowed: boolean) => {
      capture.allowed.push(allowed);
      state.control = allowed;
      return { ...state };
    },
    onControl: (fn: any) => {
      capture.control = fn;
      return () => {};
    },
  };
};

test('an allowed agent drives the receiver through the window, visibly', async ({ page }) => {
  await page.addInitScript(desktopWithTee);
  await page.goto('/');
  // The person opts in from the Data tee panel.
  await page.getByRole('button', { name: /^Data tee/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Data tee' });
  const allow = dialog.getByRole('checkbox', { name: 'Allow agents to control the radio' });
  await expect(allow).not.toBeChecked();
  await expect(dialog.getByText(/cannot transmit/)).toBeVisible();
  await allow.click();
  await expect(allow).toBeChecked();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as any).capture.allowed)).toEqual([true]);

  let id = 0;
  const ask = (action: string, args: object = {}) =>
    page.evaluate(
      async ({ request }) => {
        try {
          return { result: await (window as any).capture.control(request) };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      { request: { id: ++id, action, args } },
    );

  expect((await ask('state')).result).toMatchObject({
    mode: 'live',
    backend: 'hackrf',
    protocol: 'zigbee',
    running: false,
  });
  // A protocol and a frequency: the window shows both and says an agent did it.
  expect(
    (await ask('set_receiver', { protocol: 'ble', frequency_mhz: 2426 })).result,
  ).toMatchObject({ applied: { protocol: 'ble', frequency: 2426 } });
  await expect(page.getByLabel('Center frequency MHz')).toHaveValue('2426.000');
  await expect(page.getByText(/An agent set protocol ble, 2426 MHz/)).toBeVisible();
  expect((await ask('state')).result).toMatchObject({ protocol: 'ble', frequencyMHz: 2426 });

  expect((await ask('start_receiver')).result).toEqual({ running: true });
  await expect(page.getByRole('button', { name: 'Stop receiver', exact: true })).toBeVisible();
  const starts = () => page.evaluate(() => (window as any).capture.starts);
  expect((await starts()).at(-1)).toMatchObject({ decoder: 'ble' });
  expect(JSON.stringify((await starts()).at(-1))).toContain('2426');

  // A change while receiving restarts the receiver with it.
  await ask('set_receiver', { frequency_mhz: 2480 });
  await expect.poll(async () => JSON.stringify((await starts()).at(-1))).toContain('2480');
  expect((await ask('state')).result).toMatchObject({ running: true, frequencyMHz: 2480 });

  // Refusals come back as errors and change nothing.
  expect((await ask('set_receiver', { frequency_mhz: 9000 })).error).toMatch(/1 to 6000/);
  expect((await ask('set_receiver', { protocol: 'zwave' })).error).toMatch(/protocol must be/);
  await expect(page.getByLabel('Center frequency MHz')).toHaveValue('2480.000');

  expect((await ask('stop_receiver')).result).toEqual({ running: false });
  await expect(page.getByRole('button', { name: 'Start receiver', exact: true })).toBeVisible();
  await expect(page.getByText(/An agent stopped the receiver/)).toBeVisible();
});

test('an allowed agent starts and stops a Discovery scan in the window', async ({ page }) => {
  await page.addInitScript(desktopWithTee);
  await page.goto('/');
  await page.getByRole('button', { name: /^Data tee/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Data tee' });
  let id = 0;
  const ask = (action: string, args: object = {}) =>
    page.evaluate(
      async ({ request }) => {
        try {
          return { result: await (window as any).capture.control(request) };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      { request: { id: ++id, action, args } },
    );
  // The tee process refuses control while it is off; the window handler is
  // what runs once it is allowed.
  await dialog.getByRole('checkbox', { name: 'Allow agents to control the radio' }).click();
  await page.keyboard.press('Escape');
  const starts = () => page.evaluate(() => (window as any).capture.starts);

  expect((await ask('start_discovery', { profile: 'fast' })).error).toMatch(
    /profile must be one of quick, normal, thorough, watch/,
  );
  expect((await ask('start_discovery', { profile: 'quick' })).result).toMatchObject({
    scanning: true,
  });
  await expect(page.getByRole('main', { name: 'Discovery' })).toBeVisible();
  await expect(page.getByText(/An agent started a Discovery scan \(quick\)/)).toBeVisible();
  await expect(page.getByLabel('Scan profile')).toHaveValue('quick');
  await expect.poll(async () => (await starts()).at(-1)?.decoder).toBe('none');
  expect((await starts()).at(-1).sweep.length).toBeGreaterThan(0);
  await expect.poll(async () => (await ask('state')).result.scanning).toBe(true);
  // While it scans, the receiver is not the agent's to change.
  expect((await ask('set_receiver', { frequency_mhz: 2426 })).error).toMatch(/scan is running/);
  expect((await ask('start_discovery')).result).toMatchObject({
    note: 'A scan is already running',
  });

  expect((await ask('stop_discovery')).result).toEqual({ scanning: false });
  await expect(page.getByText(/An agent stopped the Discovery scan/)).toBeVisible();
  await expect.poll(async () => (await ask('state')).result.scanning).toBe(false);
  expect((await ask('stop_discovery')).result).toMatchObject({ note: 'No scan is running' });
});

test('a failed agent start is shown and does not start the receiver later', async ({ page }) => {
  await page.addInitScript(() => {
    const capture = {
      status: (_s: any) => {},
      starts: 0,
      control: null as null | ((r: any) => Promise<unknown>),
    };
    (window as any).capture = capture;
    (window as any).radio = {
      info: async () => ({ available: true, details: 'Test board' }),
      start: async () => {
        capture.starts += 1;
        throw new Error('HackRF busy');
      },
      stop: async () => capture.status({ state: 'idle', message: 'Stopped' }),
      onSpectrum: () => () => {},
      onPackets: () => () => {},
      onStatus: (fn: any) => {
        capture.status = fn;
        return () => {};
      },
    };
    const state = { enabled: true, path: '/tmp/a.sock', clients: 1, error: null, control: true };
    (window as any).tee = {
      state: async () => ({ ...state }),
      enable: async () => ({ ...state }),
      disable: async () => ({ ...state }),
      finding: async () => {},
      onState: () => () => {},
      allowControl: async () => ({ ...state }),
      onControl: (fn: any) => {
        capture.control = fn;
        return () => {};
      },
    };
  });
  await page.goto('/');
  const ask = (id: number, action: string, args: object = {}) =>
    page.evaluate(
      async ({ request }) => {
        try {
          return { result: await (window as any).capture.control(request) };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      { request: { id, action, args } },
    );
  await expect.poll(() => page.evaluate(() => !!(window as any).capture.control)).toBe(true);
  expect((await ask(1, 'start_receiver')).error).toMatch(/HackRF busy/);
  await expect(page.getByText('HackRF busy').first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).capture.starts)).toBe(1);
  // A later change of settings must not start the receiver unasked.
  await ask(2, 'set_receiver', { frequency_mhz: 2480 });
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => (window as any).capture.starts)).toBe(1);
  await expect(page.getByRole('button', { name: 'Start receiver', exact: true })).toBeVisible();
});

test('an agent sets ESB and a BLE connection as their panels do', async ({ page }) => {
  await page.addInitScript(desktopWithTee);
  await page.goto('/');
  await page.getByRole('button', { name: /^Data tee/ }).click();
  await page
    .getByRole('dialog', { name: 'Data tee' })
    .getByRole('checkbox', { name: 'Allow agents to control the radio' })
    .click();
  await page.keyboard.press('Escape');
  let id = 0;
  const ask = (action: string, args: object = {}) =>
    page.evaluate(
      async ({ request }) => {
        try {
          return { result: await (window as any).capture.control(request) };
        } catch (e) {
          return { error: (e as Error).message };
        }
      },
      { request: { id: ++id, action, args } },
    );
  const lastStart = () => page.evaluate(() => (window as any).capture.starts.at(-1));

  // ESB at 1 Mb/s for one address with CRC-8: the receiver gets exactly that.
  const esb = await ask('set_receiver', {
    protocol: 'esb',
    esb_rate: '1m',
    esb_address: 'E7E7E7E7E7',
    esb_crc: 1,
  });
  expect(esb.result).toMatchObject({ applied: { esb: { rate: '1m', crc: 1 } } });
  await expect(
    page.getByText(/An agent set protocol esb, ESB 1m, ESB address e7e7e7e7e7, ESB CRC-8/),
  ).toBeVisible();
  expect((await ask('state')).result).toMatchObject({
    protocol: 'esb',
    esb: { rate: '1m', address: 'e7e7e7e7e7', crc: 1 },
  });
  await ask('start_receiver');
  expect(await lastStart()).toMatchObject({
    decoder: 'esb',
    esb: { rate: '1m', address: 'e7e7e7e7e7', crc: 1 },
  });
  // Back to any address: CRC-16, restarted with it.
  await ask('set_receiver', { esb_address: '', esb_crc: 2 });
  await expect.poll(async () => (await lastStart()).esb).toEqual({ rate: '1m', crc: 2 });
  await ask('stop_receiver');

  // A BLE connection on data channel 10: the BLE panel shows it, the receiver uses it.
  const ble = await ask('set_receiver', {
    protocol: 'ble',
    frequency_mhz: 2424,
    ble_access_address: '71764129',
    ble_crc_init: '555555',
  });
  expect(ble.error).toBeUndefined();
  await expect(page.getByLabel('BLE receive mode')).toHaveValue('connection');
  await expect(page.getByLabel('BLE access address')).toHaveValue('71764129');
  await expect(page.getByLabel('BLE CRC init')).toHaveValue('555555');
  expect((await ask('state')).result).toMatchObject({
    frequencyMHz: 2424,
    bleConnection: { accessAddress: '71764129', crcInit: '555555' },
  });
  await ask('start_receiver');
  expect(await lastStart()).toMatchObject({
    decoder: 'ble',
    bleAccessAddress: 0x71764129,
    bleCrcInit: 0x555555,
  });
  // Cleared: back to advertising and connection discovery.
  await ask('set_receiver', { ble_access_address: '', ble_crc_init: '' });
  await expect(page.getByLabel('BLE receive mode')).toHaveValue('discover');
  expect((await ask('state')).result).toMatchObject({ bleConnection: null });
  await ask('stop_receiver');
});
