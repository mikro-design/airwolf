import { expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { decode, integrityLabel } from '../src/lib/decoder';
import { iqFrame } from '../src/lib/iq';
import { pcapUnsupported } from '../src/lib/capture';
import { nativeDissection } from '../src/lib/dissection';
import { deriveReceiver } from '../src/lib/receiver-config';
import { profiles } from '../src/lib/protocols';
import {
  rfidBitsOf,
  rfidCommand,
  rfidCrc16,
  rfidCrc5,
  rfidIntegrity,
  rfidMetadata,
  sgtin96,
} from '../src/lib/rfid';
import type { NativePacket } from '../src/lib/types';
const require = createRequire(import.meta.url);
const { validate, validatePacket } = require('../electron/radio.cjs');
const { receiverCenterHz } = require('../electron/dsrc-context.cjs');

// Real native worker events: the fake-HackRF worker run over generated
// inventories (tests/independent/rfid.py), FM0 and Miller-4 tags.
const events: NativePacket[] = readFileSync(
  new URL('./fixtures/rfid-events.jsonl', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));

// Independent oracle: CRCs by polynomial long division over the bit string.
function divide(bits: number[], generator: number[]): number[] {
  const r = [...bits];
  for (let i = 0; i + generator.length <= r.length; i++)
    if (r[i]) for (let k = 0; k < generator.length; k++) r[i + k] ^= generator[k];
  return r.slice(r.length - generator.length + 1);
}
const bitsFrom = (text: string) => [...text].map(Number);
const ascii = (text: string) =>
  [...text].flatMap((c) => bitsFrom(c.charCodeAt(0).toString(2).padStart(8, '0')));
const asNumber = (bits: number[]) => bits.reduce((v, b) => v * 2 + b, 0);
const field = (value: number, width: number) =>
  bitsFrom(value.toString(2).padStart(width, '0')).slice(-width);
// CRC-16 as sent: a preset register is the same as complementing the first 16
// message bits (messages here are at least that long); the result is inverted.
function crc16Bits(message: number[]) {
  const xored = message.map((b, i) => (i < 16 ? b ^ 1 : b));
  const rem = divide([...xored, ...Array(16).fill(0)], bitsFrom('10001000000100001'));
  return rem.map((b) => b ^ 1);
}
function crc5Bits(message: number[]) {
  const preset = [0, 1, 0, 0, 1];
  const xored = message.map((b, i) => (i < 5 ? b ^ preset[i] : b));
  return divide([...xored, ...Array(5).fill(0)], bitsFrom('101001'));
}
const pack = (bits: number[]) => {
  const out = Array((bits.length + 7) >> 3).fill(0);
  bits.forEach((b, i) => (out[i >> 3] |= b << (7 - (i & 7))));
  return out;
};

test('Gen2 CRC-5 and CRC-16 match the catalogue check values and long division', () => {
  // CRC-16/GENIBUS (the Gen2 CRC-16) of "123456789" is 0xD64E; CRC-5/EPC-C1G2 is 0.
  expect(rfidCrc16(ascii('123456789')) ^ 0xffff).toBe(0xd64e);
  expect(rfidCrc5(ascii('123456789'))).toBe(0);
  for (const message of ['1000000000000000', '1100000100101101110101', ascii('Gen2').join('')]) {
    const bits = bitsFrom(message);
    expect(rfidCrc16(bits) ^ 0xffff).toBe(asNumber(crc16Bits(bits)));
    expect(rfidCrc16([...bits, ...crc16Bits(bits)])).toBe(0x1d0f);
    expect(rfidCrc5(bits)).toBe(asNumber(crc5Bits(bits)));
    expect(rfidCrc5([...bits, ...crc5Bits(bits)])).toBe(0);
  }
});

test('commands are recognized only when complete, with their CRC', () => {
  // Query: DR 64/3, Miller-4, TRext 0, Sel All, S1, target A, Q 4.
  const body = [
    1,
    0,
    0,
    0,
    1,
    ...field(2, 2),
    0,
    ...field(0, 2),
    ...field(1, 2),
    0,
    ...field(4, 4),
  ];
  const query = [...body, ...crc5Bits(body)];
  expect(rfidCommand(query)).toEqual({ name: 'Query', check: 'crc5' });
  const corrupt = [...query];
  corrupt[13] ^= 1;
  expect(rfidCommand(corrupt)).toBeNull();
  expect(rfidCommand(query.slice(0, 21))).toBeNull();
  expect(rfidCommand([0, 0, 0, 1])).toEqual({ name: 'QueryRep', check: 'none' });
  expect(rfidCommand([0, 1, ...field(0xbeef, 16)])).toEqual({ name: 'ACK', check: 'none' });
  expect(rfidCommand([0, 1, ...field(0xbeef, 15)])).toBeNull();
  expect(rfidCommand(field(0xc0, 8))).toEqual({ name: 'NAK', check: 'none' });
  // Read: EPC bank, word pointer 2 (one EBV block), 6 words, handle.
  const read = [...field(0xc2, 8), 0, 1, ...field(2, 8), ...field(6, 8), ...field(0x1234, 16)];
  expect(rfidCommand([...read, ...crc16Bits(read)])).toEqual({ name: 'Read', check: 'crc16' });
  // A two-block EBV pointer (word 200) lengthens the command by 8 bits.
  const far = [...field(0xc2, 8), 1, 1, 1, ...field(1, 7), 0, ...field(72, 7), ...field(1, 8)];
  const farRead = [...far, ...field(0x1234, 16)];
  expect(rfidCommand([...farRead, ...crc16Bits(farRead)])?.name).toBe('Read');
  // An unnamed 16-bit code (0xE0xx) carries its CRC-16 and is named by code.
  const custom = [...field(0xe00a, 16), ...field(0xabcdef, 24)];
  expect(rfidCommand([...custom, ...crc16Bits(custom)])).toEqual({
    name: '0xE00A',
    check: 'crc16',
  });
});

test('SGTIN-96 decodes to its GTIN-14 with check digit and serial (EPC TDS example)', () => {
  const epc = rfidBitsOf(
    [0x30, 0x74, 0x25, 0x7b, 0xf7, 0x19, 0x4e, 0x40, 0x00, 0x00, 0x1a, 0x85],
    96,
  );
  expect(sgtin96(epc)).toEqual({ filter: 3, gtin: '80614141123458', serial: '6789' });
  expect(sgtin96(epc.slice(0, 95))).toBeNull();
});

test('every native worker event validates and decodes to its own kind and integrity', () => {
  const kinds = new Set(events.map((e) => `${e.phy} ${e.rfidKind} ${e.rfidEncoding ?? ''}`));
  for (const kind of ['Select', 'Query', 'QueryRep', 'QueryAdjust', 'ACK', 'Req_RN', 'Read', 'NAK'])
    expect(kinds).toContain(`reader ${kind} `);
  for (const kind of ['RN16', 'EPC', 'Handle', 'Data'])
    for (const encoding of ['FM0', 'Miller-4']) expect(kinds).toContain(`tag ${kind} ${encoding}`);
  events.forEach((event, i) => {
    expect(() => validatePacket(event)).not.toThrow();
    const frame = iqFrame(event, i);
    expect(frame.protocol).toBe('rfid');
    expect(frame.type).toBe(event.rfidKind);
    expect(frame.integrity).toBe(event.integrity);
    expect(frame.rfidBits).toBe(event.rfidBits);
    expect(frame.warnings.filter((w) => w.includes('incorrect'))).toEqual([]);
    expect(integrityLabel(frame)).toMatch(/^CRC (correct|not checked)$/);
    expect(rfidMetadata(frame)).toMatch(
      event.phy === 'reader' ? /^Reader command · Tari/ : /^Tag reply · (FM0|Miller-4) · BLF/,
    );
    const checked = frame.fields.find((f) => f.id === 'rfid-crc16' || f.id === 'rfid-crc5');
    if (event.integrity === 'valid') expect(checked?.value).toContain('valid');
    // Every mapped field lies inside the frame's bytes.
    for (const f of frame.fields.filter((f) => f.mapped !== false))
      expect(f.offset + f.length).toBeLessThanOrEqual(event.bytes.length);
  });
  const epc = iqFrame(
    events.find((e) => e.rfidKind === 'EPC')!,
    0,
  );
  expect(epc.fields.map((f) => f.id)).toEqual(
    expect.arrayContaining(['rfid-pc-length', 'rfid-epc', 'rfid-crc16']),
  );
  expect(epc.source).toMatch(/^EPC [0-9A-F]+$/);
  const query = iqFrame(
    events.find((e) => e.rfidKind === 'Query')!,
    0,
  );
  expect(query.summary).toMatch(
    /^Query · DR (8|64\/3) · (FM0|Miller-\d) · Q \d+ · S\d · [AB] · BLF \d+ kHz$/,
  );
});

test('altered RFID events are refused', () => {
  const reply = events.find((e) => e.rfidKind === 'EPC')!;
  const query = events.find((e) => e.rfidKind === 'Query')!;
  const rn16 = events.find((e) => e.rfidKind === 'RN16')!;
  const flipped = { ...reply, bytes: [...reply.bytes] };
  flipped.bytes[2] ^= 0x10;
  const padded = { ...rn16, rfidBits: 15 };
  const bad = [
    flipped,
    { ...reply, integrity: 'unchecked' },
    { ...rn16, integrity: 'valid' },
    padded,
    { ...query, rfidTrcalUs: undefined },
    { ...query, rfidTariUs: 40 },
    { ...query, rfidBlfHz: 250000 },
    { ...reply, rfidTariUs: 12.5 },
    { ...reply, rfidEncoding: 'Miller-3' },
    { ...reply, rfidBlfHz: 5000 },
    { ...reply, rfidEchoed: true },
    { ...reply, phy: 'uplink' },
    { ...reply, frequencyHz: 2440000000 },
    { ...reply, channel: 3 },
    { ...reply, rfidKind: 'Handle' },
    { ...query, rfidKind: 'Select' },
  ];
  for (const event of bad) expect(() => validatePacket(event), JSON.stringify(event)).toThrow();
  const ble = { ...reply, protocol: 'zigbee' };
  expect(() => validatePacket(ble)).toThrow();
});

test('integrity in the inspector follows the bits, not the label', () => {
  const reply = events.find((e) => e.rfidKind === 'Handle')!;
  const bits = rfidBitsOf(reply.bytes, reply.rfidBits);
  expect(rfidIntegrity('tag', 'Handle', bits)).toBe('valid');
  bits[3] ^= 1;
  expect(rfidIntegrity('tag', 'Handle', bits)).toBe('invalid');
  const frame = decode(pack(bits), 'rfid', {
    id: 1,
    time: 0,
    rfidLink: 'tag',
    rfidKind: 'Handle',
    rfidBits: 32,
  });
  expect(frame.integrity).toBe('invalid');
  expect(frame.warnings).toContain('CRC incorrect or frame incomplete.');
});

test('UHF RFID tuning, receiver and export', () => {
  const config = { decoder: 'rfid', frequency: 866.3, sampleRate: 8, lna: 32, vga: 30 };
  for (const sampleRate of [8, 10, 16, 20])
    expect(() => validate({ ...config, sampleRate })).not.toThrow();
  for (const frequency of [839.9, 960.1, 2440])
    expect(() => validate({ ...config, frequency })).toThrow();
  expect(receiverCenterHz('rfid', 866300000, 8000000)).toBe(868300000);
  const derive = (frequency: number) =>
    deriveReceiver({ profileId: 'rfid', frequency, sampleRate: 8 } as never).decoder;
  expect(derive(866.3)).toBe('rfid');
  expect(derive(915.25)).toBe('rfid');
  expect(derive(433.92)).toBe('none');
  const profile = profiles.find((p) => p.id === 'rfid')!;
  expect(profile.frequency).toBe(866.3);
  expect(profile.note).toMatch(/generated inventories only/);
  const frame = iqFrame(events[0], 0);
  expect(pcapUnsupported(frame)).toMatch(/no standard PCAP link type/);
  expect(nativeDissection('rfid')).toBe(false);
});
