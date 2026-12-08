import { expect, test } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { decode, crc16 } from '../src/lib/decoder';
import { writeWpanTap } from '../src/lib/wpan-capture';
import { readPcap, writePcap, writePcapng } from '../src/lib/capture';
import { dissectionRequest } from '../src/lib/dissection';
import { wifiCrc32 } from '../src/lib/wifi';
import { receiverPresets } from '../src/lib/receiver';
import { uwbSummary } from '../src/lib/uwb';
import type { UwbInfo } from '../src/lib/types';

const require = createRequire(import.meta.url);
const {
  createRadio,
  validate,
  validatePacket,
  validateSpectrum,
} = require('../electron/radio.cjs');

const config = {
  backend: 'fsw',
  frequency: 6489.6,
  sampleRate: 998.4,
  lna: 16,
  vga: 20,
  decoder: 'uwb',
  fsw: { host: '10.1.1.207', referenceLevel: -30, captureMs: 1, triggerLevel: -50 },
};

test('UWB is received through the FSW at 998.4 MS/s on a channel centre, with a trigger level', () => {
  expect(() => validate(config)).not.toThrow();
  expect(() => validate({ ...config, frequency: 7987.2 })).not.toThrow();
  expect(() => validate({ ...config, frequency: 6490 })).toThrow(/channel centre/);
  expect(() => validate({ ...config, frequency: 10500 })).toThrow(/Frequency/);
  expect(() => validate({ ...config, sampleRate: 20 })).toThrow(/998.4/);
  const { fsw: _, ...hackrf } = { ...config, backend: 'hackrf' };
  expect(() => validate(hackrf)).toThrow(/R&S FSW/);
  // Wideband rate is for UWB only; UWB captures are short.
  expect(() => validate({ ...config, decoder: 'none' })).toThrow();
  expect(() => validate({ ...config, fsw: { ...config.fsw, captureMs: 50 } })).toThrow(
    /0.25, 1 or 5 ms/,
  );
  expect(() => validate({ ...config, fsw: { ...config.fsw, triggerLevel: undefined } })).toThrow(
    /trigger level/,
  );
  expect(() => validate({ ...config, fsw: { ...config.fsw, triggerLevel: -56 } })).toThrow(
    /trigger level/,
  );
  // A trigger level belongs to UWB captures only.
  expect(() =>
    validate({
      ...config,
      frequency: 2437,
      sampleRate: 20,
      decoder: 'wifi',
      fsw: { ...config.fsw, captureMs: 50 },
    }),
  ).toThrow(/trigger level applies to UWB/);
});

test('the FSW worker gets the UWB rate, capture length in samples and trigger level', async () => {
  const argv: string[][] = [];
  const radio = createRadio(
    () => {},
    () => {},
    {
      spawn: (_bin: string, args: string[]) => {
        argv.push(args);
        const child: any = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0)));
        child.kill = () => true;
        return child;
      },
      execFile: () => {},
    },
  );
  await radio.start(config);
  await radio.stop();
  const args = argv[0];
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(after('--frequency')).toBe('6489600000');
  expect(after('--sample-rate')).toBe('998400000');
  expect(after('--capture-samples')).toBe('998400');
  expect(after('--trigger-level')).toBe('-50');
  expect(after('--decoder')).toBe('uwb');
});

const psdu = (() => {
  const body = [0x41, 0x88, 0x01, 0x34, 0x12, 0xff, 0xff, 0x78, 0x56, 0x01, 0x02];
  const fcs = crc16(body);
  return [...body, fcs & 255, fcs >> 8];
})();
const uwb: UwbInfo = {
  code: 9,
  prfMhz: 62.4,
  rateKbps: 6810,
  phrRateKbps: 850,
  sfd: '0',
  sts: false,
  ranging: true,
  fcsBits: 16,
  preambleSymbols: 64,
  preambleField: 64,
  rsCorrections: 1,
  phrCorrected: false,
  cfoHz: 129800,
  rmarkerSample: 74150.5,
};
const event = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  type: 'packet',
  synthetic: false,
  protocol: 'uwb',
  bytes: psdu,
  time: 1,
  channel: 5,
  frequencyHz: 6489600000,
  sampleRateHz: 998400000,
  firstSample: 1000,
  endSample: 120000,
  integrity: 'valid',
  uwb,
  ...extra,
});

test('UWB packet events are checked strictly, including the FCS', () => {
  expect(() => validatePacket(event())).not.toThrow();
  expect(() =>
    validatePacket(
      event({ channel: 9, frequencyHz: 7987200000, uwb: { ...uwb, code: 3, prfMhz: 15.6 } }),
    ),
  ).not.toThrow();
  const body = psdu.slice(0, -2);
  const c32 = wifiCrc32(body);
  const long = [...body, c32 & 255, (c32 >>> 8) & 255, (c32 >>> 16) & 255, c32 >>> 24];
  expect(() => validatePacket(event({ bytes: long, uwb: { ...uwb, fcsBits: 32 } }))).not.toThrow();
  const damaged = [...psdu];
  damaged[3] ^= 1;
  const bad: Record<string, unknown>[] = [
    { bytes: damaged },
    { bytes: long },
    { sampleRateHz: 20000000 },
    { frequencyHz: 6489000000 },
    { channel: 4 },
    { integrity: 'invalid' },
    { uwb: undefined },
    { uwb: { ...uwb, code: 25 } },
    { uwb: { ...uwb, prfMhz: 15.6 } },
    { uwb: { ...uwb, rateKbps: 1700 } },
    { uwb: { ...uwb, sfd: '5' } },
    { uwb: { ...uwb, rmarkerSample: 999 } },
    { uwb: { ...uwb, preambleField: 32 } },
    { bytes: Array(128).fill(0) },
  ];
  for (const extra of bad)
    expect(() => validatePacket(event(extra)), JSON.stringify(extra)).toThrow();
  // UWB metadata on another protocol is refused.
  expect(() =>
    validatePacket({
      ...event(),
      protocol: '15p4',
      channel: 11,
      frequencyHz: 2405000000,
      sampleRateHz: 8000000,
    }),
  ).toThrow(/UWB metadata/);
  const spectrum = {
    version: 1,
    type: 'spectrum',
    synthetic: false,
    decoder: 'uwb',
    sampleRateHz: 998400000,
    frequencyHz: 6489600000,
    centerFrequencyHz: 6489600000,
    bins: Array(2048).fill(-90),
    time: 0,
    samples: 2048,
    firstSample: 0,
    endSample: 2048,
    queueDroppedSamples: 0,
    displaySkipped: 0,
    packetQueueDrops: 0,
    decodedFrames: 0,
    syncCandidates: 0,
    crcFailures: 0,
  };
  expect(() => validateSpectrum(spectrum)).not.toThrow();
  expect(() => validateSpectrum({ ...spectrum, sampleRateHz: 20000000 })).toThrow();
  expect(() => validateSpectrum({ ...spectrum, decoder: 'none' })).toThrow();
});

test('a UWB frame is shown as an 802.15.4 MAC frame with its PHY details', () => {
  const frame = decode(psdu, 'uwb', { id: 1, time: 0, channel: 5, origin: 'live', uwb });
  expect(frame.frequency).toBe(6489.6);
  expect(frame.integrity).toBe('valid');
  expect(frame.checksum?.algorithm).toMatch(/IEEE 802.15.4 FCS/);
  expect(frame.type).not.toBe('Malformed / unsupported');
  expect(uwbSummary(uwb)).toMatch(/code 9 · 62.4 MHz PRF · 6.81 Mb\/s \(PHR 0.85\) · SFD 0/);
  // A 4-octet FCS is checked as CRC-32 and not parsed as MAC payload.
  const body = psdu.slice(0, -2);
  const c32 = wifiCrc32(body);
  const long = [...body, c32 & 255, (c32 >>> 8) & 255, (c32 >>> 16) & 255, c32 >>> 24];
  const wide = decode(long, 'uwb', {
    id: 2,
    time: 0,
    channel: 9,
    origin: 'live',
    uwb: { ...uwb, fcsBits: 32 },
  });
  expect(wide.integrity).toBe('valid');
  expect(wide.checksum?.algorithm).toMatch(/CRC-32/);
  expect(wide.fields.find((f) => f.id === 'fcs')?.length).toBe(4);
  // PCAP TAP: FCS type and channel page 4.
  const tap = writeWpanTap(frame);
  expect(tap[8]).toBe(1);
  expect(Array.from(tap.slice(16, 19))).toEqual([5, 0, 4]);
  expect(writeWpanTap(wide)[8]).toBe(2);
  // Saved and opened again: still UWB on its channel, either FCS length checked.
  const damaged = [...long];
  damaged[2] ^= 1;
  const bad = decode(damaged, 'uwb', {
    id: 3,
    time: 0,
    channel: 9,
    origin: 'live',
    uwb: { ...uwb, fcsBits: 32 },
  });
  for (const write of [writePcap, writePcapng]) {
    const loaded = readPcap(write([frame, wide, bad]).buffer as ArrayBuffer);
    expect(loaded.map((f) => [f.protocol, f.channel, f.frequency, f.integrity, f.bytes])).toEqual([
      ['uwb', 5, 6489.6, 'valid', psdu],
      ['uwb', 9, 7987.2, 'valid', long],
      ['uwb', 9, 7987.2, 'invalid', damaged],
    ]);
    expect(loaded[1].checksum?.algorithm).toMatch(/CRC-32/);
    expect(loaded[1].fields.find((f) => f.id === 'fcs')?.length).toBe(4);
  }
  // The native inspector reads it as 802.15.4; a 4-octet FCS stays local.
  expect(dissectionRequest([frame], frame).frames[0].protocol).toBe('15p4');
  expect(() => dissectionRequest([wide], wide)).toThrow(/2-octet FCS/);
  expect(receiverPresets('uwb').map((p) => p.channel)).toEqual([
    0, 1, 2, 3, 5, 6, 8, 9, 10, 12, 13, 14,
  ]);
});
