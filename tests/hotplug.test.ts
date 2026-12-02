import { expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const { createRadio } = createRequire(import.meta.url)('../electron/radio.cjs');

const serial = '00000000000000000000000000000001';
const hackrf = { frequency: 2402, sampleRate: 8, lna: 24, vga: 24, decoder: 'ble', serial };
const pluto = {
  backend: 'pluto',
  frequency: 2402,
  sampleRate: 8,
  decoder: 'ble',
  lna: 16,
  vga: 20,
  iio: {
    uri: 'usb:0.5.5',
    channel: 0,
    gain: 30,
    gainMode: 'manual',
    bandwidth: 0,
    adcBits: 12,
    serial: '03df6482331f',
  },
};

// A fake USB bus and native workers: each spawn is a worker the test ends
// as a device failure would (exit 1 with the worker's error on stderr).
function harness() {
  const statuses: any[] = [],
    spawns: string[][] = [],
    children: any[] = [];
  const bus = { hackrf: [] as string[], pluto: [] as { uri: string; description: string }[] };
  const radio = createRadio(
    () => {},
    (status: any) => statuses.push(status),
    {
      reconnectMs: 20,
      spawn: (_bin: string, argv: string[]) => {
        const child: any = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.kill = () => child.emit('close', null);
        child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0)));
        spawns.push(argv);
        children.push(child);
        return child;
      },
      execFile: (bin: string, _args: string[], _options: any, done: any) =>
        done(
          null,
          bin.includes('iio')
            ? JSON.stringify({ version: 1, type: 'iio-devices', devices: bus.pluto })
            : JSON.stringify({
                version: 1,
                type: 'devices',
                available: bus.hackrf.length > 0,
                details: '',
                serials: bus.hackrf,
              }),
          '',
        ),
    },
  );
  const fail = (message: string) => {
    const child = children.at(-1);
    child.stderr.write(message);
    setTimeout(() => child.emit('close', 1), 5);
  };
  const until = async (check: () => boolean) => {
    for (let n = 0; n < 200 && !check(); n++) await new Promise((r) => setTimeout(r, 10));
    expect(check()).toBe(true);
  };
  return { radio, statuses, spawns, bus, fail, until };
}
const plutoUri = (argv: string[]) => argv[argv.indexOf('--uri') + 1];

test('an unplugged HackRF is waited for, and reception resumes when it is back', async () => {
  const h = harness();
  h.bus.hackrf = [serial];
  await h.radio.start(hackrf, undefined, { reconnect: true });
  // Unplugged: gone from the bus, and the worker stops with its error.
  h.bus.hackrf = [];
  h.fail('HackRF stream stopped unexpectedly (device disconnected or USB error)');
  await h.until(() => h.statuses.some((s) => s.waitingForDevice));
  expect(h.statuses.at(-1)).toMatchObject({
    state: 'starting',
    message: expect.stringContaining('HackRF not found on USB'),
  });
  // Still away: no new worker.
  await new Promise((r) => setTimeout(r, 80));
  expect(h.spawns).toHaveLength(1);
  h.bus.hackrf = [serial];
  await h.until(() => h.spawns.length === 2);
  expect(h.spawns[1]).toEqual(h.spawns[0]);
  expect(h.statuses.some((s) => s.message.includes('HackRF found again'))).toBe(true);
  await h.radio.stop();
});

test('another HackRF on the bus does not stand in for the one that was unplugged', async () => {
  const h = harness();
  await h.radio.start(hackrf, undefined, { reconnect: true });
  h.fail('HackRF stream stopped unexpectedly');
  await h.until(() => h.statuses.some((s) => s.waitingForDevice));
  h.bus.hackrf = ['00000000000000000000000000000002'];
  await new Promise((r) => setTimeout(r, 100));
  expect(h.spawns).toHaveLength(1);
  await h.radio.stop();
});

test('a Pluto plugged back in at a new USB address is found by its serial', async () => {
  const h = harness();
  await h.radio.start(pluto, undefined, { reconnect: true });
  h.fail('Pluto receiver: Receive IIO samples: No such device');
  await h.until(() => h.statuses.some((s) => s.waitingForDevice));
  h.bus.pluto = [
    { uri: 'usb:0.7.5', description: 'PlutoSDR (ADALM-PLUTO), serial=ffff00000000' },
    { uri: 'usb:0.6.5', description: 'PlutoSDR (ADALM-PLUTO), serial=03DF6482331F' },
  ];
  await h.until(() => h.spawns.length === 2);
  expect(plutoUri(h.spawns[1])).toBe('usb:0.6.5');
  expect(h.statuses.some((s) => s.iioUri === 'usb:0.6.5')).toBe(true);
  await h.radio.stop();
});

test('a Pluto replugged while idle: the next start moves to its new address at once', async () => {
  const h = harness();
  h.bus.pluto = [{ uri: 'usb:0.6.5', description: 'PlutoSDR, serial=03df6482331f' }];
  await h.radio.start(pluto, undefined, { reconnect: true });
  // The worker cannot open the old address; the Pluto is at a new one.
  h.fail('Pluto receiver: Open IIO receiver: No such device');
  await h.until(() => h.spawns.length === 2);
  expect(plutoUri(h.spawns[1])).toBe('usb:0.6.5');
  expect(h.statuses.some((s) => s.waitingForDevice)).toBe(false);
  await h.radio.stop();
});

test('a failure with the device still there is a real error, not a wait', async () => {
  const h = harness();
  h.bus.hackrf = [serial];
  await h.radio.start(hackrf, undefined, { reconnect: true });
  h.fail('hackrf_open: Access denied');
  await h.until(() => h.statuses.at(-1)?.state === 'error');
  expect(h.statuses.at(-1).message).toContain('Access denied');
  await new Promise((r) => setTimeout(r, 60));
  expect(h.spawns).toHaveLength(1);
});

test('stop ends the wait; without reconnect a lost device is an error as before', async () => {
  const h = harness();
  await h.radio.start(hackrf, undefined, { reconnect: true });
  h.fail('HackRF stream stopped unexpectedly');
  await h.until(() => h.statuses.some((s) => s.waitingForDevice));
  await h.radio.stop();
  expect(h.statuses.at(-1)).toMatchObject({ state: 'idle' });
  h.bus.hackrf = [serial];
  await new Promise((r) => setTimeout(r, 100));
  expect(h.spawns).toHaveLength(1);

  const plain = harness();
  await plain.radio.start(hackrf);
  plain.fail('HackRF stream stopped unexpectedly');
  await plain.until(() => plain.statuses.at(-1)?.state === 'error');
  expect(plain.statuses.some((s) => s.waitingForDevice)).toBe(false);
});

test('a device that keeps failing right after it is found ends in an error', async () => {
  const h = harness();
  h.bus.pluto = [{ uri: 'usb:0.6.5', description: 'PlutoSDR, serial=03df6482331f' }];
  await h.radio.start(pluto, undefined, { reconnect: true });
  // Each start fails to open at the old address while the Pluto sits at
  // the new one; after three quick restarts the error is shown.
  for (let n = 1; n <= 4; n++) {
    await h.until(() => h.spawns.length === n);
    h.fail('Pluto receiver: Open IIO receiver: No such device');
    await new Promise((r) => setTimeout(r, 30));
    if (h.statuses.at(-1)?.state === 'error') break;
  }
  await h.until(() => h.statuses.at(-1)?.state === 'error');
  expect(h.spawns.length).toBeLessThanOrEqual(4);
});
