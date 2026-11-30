import { expect, test } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRadio, validate } = require('../electron/radio.cjs');
const fsw = require('../electron/fsw.cjs');

const config = {
  backend: 'fsw',
  frequency: 2437,
  sampleRate: 20,
  lna: 16,
  vga: 20,
  decoder: 'wifi',
  fsw: { host: '10.1.1.207', referenceLevel: -30, captureMs: 50 },
};

function setup(execFile: (...args: any[]) => void = () => {}) {
  const children: any[] = [],
    status: any[] = [],
    spectra: any[] = [];
  const spawn = (bin: string, args: string[]) => {
    const child: any = new EventEmitter();
    child.stdout = new PassThrough();
    child.stdin = new PassThrough();
    child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0)));
    child.stderr = new PassThrough();
    child.bin = bin;
    child.args = args;
    child.kill = () => {
      queueMicrotask(() => child.emit('close', 0));
      return true;
    };
    children.push(child);
    return child;
  };
  const radio = createRadio(
    (s: any) => spectra.push(s),
    (s: any) => status.push(s),
    { spawn, execFile },
  );
  return { radio, children, status, spectra };
}

test('FSW settings are checked before a worker starts', () => {
  expect(() => validate(config)).not.toThrow();
  for (const host of ['fsw.lab', '192.0.2.10:5025', '[2001:db8::1]', '[2001:db8::1]:5025'])
    expect(() => fsw.host(host)).not.toThrow();
  for (const host of [
    '',
    'host\n--transmit',
    '-flag',
    'a b',
    'host:0',
    'host:65536',
    'x'.repeat(256),
  ])
    expect(() => validate({ ...config, fsw: { ...config.fsw, host } })).toThrow(/FSW/);
  expect(() => validate({ ...config, fsw: { ...config.fsw, referenceLevel: 31 } })).toThrow(
    /reference level/,
  );
  expect(() => validate({ ...config, fsw: { ...config.fsw, captureMs: 30 } })).toThrow(
    /FSW captures/,
  );
  expect(() => validate({ ...config, fsw: undefined })).toThrow(/host/);
  expect(() => validate({ ...config, backend: 'hackrf' })).toThrow(/FSW backend/);
  expect(() => validate({ ...config, serial: 'abc' })).toThrow(/host/);
  expect(() => validate({ ...config, amp: true })).toThrow(/HackRF settings/);
  // Burst reception: nothing that needs a continuous stream.
  expect(() => validate({ ...config, decoder: 'gps', frequency: 1575.42, sampleRate: 8 })).toThrow(
    /bursts/,
  );
  expect(() => validate({ ...config, decoder: 'ble', bleFollow: true })).toThrow(/continuous/);
  // Explore sweeps run as the FSW's own swept spectrum: power only.
  expect(() => validate({ ...config, decoder: 'none', sweep: [[1, 6000]] })).not.toThrow();
  expect(() => validate({ ...config, decoder: 'ble', sweep: [[2400, 2500]] })).toThrow(
    /power only/,
  );
});

test('the FSW worker gets its address, reference level and capture length in samples', async () => {
  const { radio, children, status } = setup();
  await radio.start(config);
  expect(children[0].bin).toMatch(/airwolf-fsw(\.exe)?$/);
  expect(status[0]).toMatchObject({ state: 'starting', message: 'Connecting to the FSW…' });
  const args: string[] = children[0].args;
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(args).toContain('--live');
  expect(after('--uri')).toBe('10.1.1.207');
  expect(after('--reference-level')).toBe('-30');
  // 50 ms at 20 MS/s.
  expect(after('--capture-samples')).toBe('1000000');
  expect(after('--frequency')).toBe('2437000000');
  expect(after('--decoder')).toBe('wifi');
  expect(args).not.toContain('--lna');
  expect(args).not.toContain('--bandwidth');
  await radio.stop();
});

test('an FSW probe reports the analyzer, and an unreachable address says what to check', async () => {
  const device = {
    version: 1,
    type: 'device',
    uri: 'fsw.lab',
    description: 'R&S FSW-43 · serial 102323 · firmware 6.20SP1 · options B24,K149',
    serial: '102323',
    receiveChannels: 1,
    validBits: 16,
    frequencyRange: '2 Hz – 43.5 GHz',
  };
  const calls: string[][] = [];
  const ok = setup((bin: string, args: string[], _options: unknown, done: any) => {
    calls.push([bin, ...args]);
    done(null, JSON.stringify(device), '');
  });
  await expect(ok.radio.info({ backend: 'fsw', uri: 'fsw.lab' })).resolves.toMatchObject({
    available: true,
    details: device.description,
    fsw: { host: 'fsw.lab', serial: '102323', frequencyRange: '2 Hz – 43.5 GHz' },
  });
  expect(calls[0][0]).toMatch(/airwolf-fsw(\.exe)?$/);
  expect(calls[0].slice(1)).toEqual(['--uri', 'fsw.lab', '--probe']);
  const silent = setup((_b: string, _a: string[], _o: unknown, done: any) =>
    done(Object.assign(new Error('timeout'), { killed: true }), '', ''),
  );
  await expect(silent.radio.info({ backend: 'fsw', uri: '192.0.2.1' })).resolves.toMatchObject({
    available: false,
    details: expect.stringMatching(/No answer from 192\.0\.2\.1 on port 5025/),
  });
  const other = setup((_b: string, _a: string[], _o: unknown, done: any) =>
    done(new Error('exit 1'), '', 'FSW receiver: Not an R&S FSW: Keysight Technologies,E36312A\n'),
  );
  await expect(other.radio.info({ backend: 'fsw', uri: '192.0.2.2' })).resolves.toMatchObject({
    available: false,
    details: 'Not an R&S FSW: Keysight Technologies,E36312A',
  });
  // A response for another address is not accepted.
  const wrong = setup((_b: string, _a: string[], _o: unknown, done: any) =>
    done(null, JSON.stringify({ ...device, uri: 'elsewhere' }), ''),
  );
  await expect(wrong.radio.info({ backend: 'fsw', uri: 'fsw.lab' })).resolves.toMatchObject({
    available: false,
  });
  expect(() => ok.radio.info({ backend: 'fsw', uri: 'bad host' })).toThrow(/FSW/);
});
