import { expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { decode } from '../src/lib/decoder';
import { readPcap, writePcap } from '../src/lib/capture';
import { flattenFields } from '../src/lib/dissection';
import { iqFrame } from '../src/lib/iq';
import { liveFrame } from '../src/lib/live-frame';
import { nbiotMib, nbiotPduPrefix } from '../src/lib/nbiot';
import { deriveReceiver } from '../src/lib/receiver-config';
import type { NativePacket } from '../src/lib/types';
const require = createRequire(import.meta.url);
const { createDissector } = require('../electron/dissector.cjs');
const { validate, validatePacket, eventReader } = require('../electron/radio.cjs');
const { receiverCenterHz } = require('../electron/dsrc-context.cjs');

// Decoded by the native receiver from a generated standalone carrier
// (NCellID 17, 8 MS/s, LO 250 kHz above the carrier).
// MIB-NB: SFN MSBs 1, hyper-SFN LSBs 1, schedulingInfoSIB1 1 (8 repetitions,
// 208 bits), value tag 3, no access barring, standalone.
const mibBytes = [0x14, 0x46, 0xc0, 0x00, 0x00];
// SIB1-NB, 208 bits: PLMN 244/81, TAC 536, band 20.
const sib1Bytes = [...Buffer.from('4340009222060430286e87d04b1390b412a1021e000000000000', 'hex')];
const mib = {
  version: 1,
  type: 'packet',
  synthetic: false,
  protocol: 'nbiot',
  frequencyHz: 900000000,
  sampleRateHz: 8000000,
  channel: 0,
  firstSample: 4978150,
  endSample: 4986663,
  time: 622.26875,
  integrity: 'valid',
  nbiotChannel: 'bcch-bch',
  nbiotCell: 17,
  nbiotSfn: 64,
  nbiotSubframe: 0,
  nbiotPorts: 1,
  nbiotMode: 'standalone',
  nbiotCombinedSubframes: 1,
  timeUncertaintyUs: 1064,
  nbiotCfoHz: 630,
  nbiotSnrDb: 16.2,
  nbiotRsrpDb: 20.4,
  nbiotRsrqDb: -9.9,
  bytes: mibBytes,
};
const sib1 = {
  ...mib,
  nbiotChannel: 'bcch-dl-sch',
  nbiotSfn: 16,
  nbiotSubframe: 4,
  nbiotCombinedSubframes: 8,
  firstSample: 1170150,
  endSample: 2298663,
  bytes: sib1Bytes,
};

test('MIB-NB fields follow TS 36.331 MasterInformationBlock-NB bit order', () => {
  expect(nbiotMib(mibBytes)).toEqual({
    sfnHigh: 1,
    hyperSfnLow: 1,
    schedulingInfoSib1: 1,
    sib1Repetitions: 8,
    sib1Bits: 208,
    valueTag: 3,
    accessBarring: false,
    mode: 'standalone',
  });
  // Scheduling 11: 16 repetitions of 680 bits; 12-15 are reserved.
  expect(nbiotMib([0x02, 0xc0, 0x00, 0, 0])).toMatchObject({
    sib1Repetitions: 16,
    sib1Bits: 680,
    mode: 'inband-same-pci',
  });
  expect(nbiotMib([0x03, 0x00, 0x40, 0, 0])).toMatchObject({ sib1Repetitions: undefined });
  expect(nbiotMib([0x00, 0x01, 0x80, 0, 0])).toMatchObject({
    accessBarring: true,
    mode: 'guardband',
  });
  expect(nbiotMib(mibBytes.slice(0, 4))).toBeUndefined();
  const frame = decode(mibBytes, 'nbiot', { id: 1, time: 1, nbiotChannel: 'bcch-bch' });
  expect(frame).toMatchObject({ type: 'BCCH-BCH · MIB-NB', hasFcs: false, warnings: [] });
  expect(frame.summary).toBe('MIB-NB · standalone · SIB1-NB ×8, 208 bits');
  expect(decode([1, 2, 3], 'nbiot', { id: 2, time: 1 }).warnings).not.toEqual([]);
  const block = decode(sib1Bytes, 'nbiot', { id: 3, time: 1, nbiotChannel: 'bcch-dl-sch' });
  expect(block).toMatchObject({ type: 'BCCH-DL-SCH · SIB1-NB', warnings: [] });
  expect(
    decode([1, 2], 'nbiot', { id: 4, time: 1, nbiotChannel: 'bcch-dl-sch' }).warnings,
  ).not.toEqual([]);
});

test('NB-IoT packets are checked against their bytes, schedule and tuning', () => {
  expect(validatePacket(mib)).toEqual(mib);
  expect(validatePacket(sib1)).toEqual(sib1);
  for (const change of [
    { nbiotCell: 504 },
    { nbiotSfn: 1024 },
    { nbiotSfn: 0 }, // SFN MSBs disagree with the MIB-NB
    { nbiotSubframe: 4 }, // the NPBCH is in subframe 0
    { nbiotPorts: 4 },
    { nbiotMode: 'guardband' }, // disagrees with the MIB-NB
    { nbiotMode: 'tdd' },
    { nbiotCombinedSubframes: 0 },
    { nbiotChannel: 'pcch' },
    { nbiotSnrDb: Infinity },
    { nbiotCfoHz: 200000 },
    { integrity: 'unchecked' },
    { bytes: mibBytes.slice(0, 4) },
    { frequencyHz: 400000000 },
    { frequencyHz: 3500000000 },
    { sampleRateHz: 12000000 },
    { channel: 1 },
  ])
    expect(() => validatePacket({ ...mib, ...change })).toThrow();
  for (const change of [{ nbiotSubframe: 0 }, { bytes: sib1Bytes.slice(1) }])
    expect(() => validatePacket({ ...sib1, ...change })).toThrow();
  // NB-IoT fields never ride on another protocol's packet.
  expect(() =>
    validatePacket({
      ...mib,
      protocol: 'lte',
      bytes: [8, 12, 0],
      ltePci: 1,
      ltePrb: 6,
      ltePorts: 1,
      lteSfn: 1,
      lteTdd: false,
    }),
  ).toThrow();
});

test('NB-IoT tuning: 450-2690 MHz, any rate, the LO 250 kHz above the carrier', () => {
  const config = { decoder: 'nbiot', frequency: 806, sampleRate: 8, lna: 32, vga: 30 };
  for (const sampleRate of [8, 10, 16, 20])
    expect(() => validate({ ...config, sampleRate })).not.toThrow();
  for (const frequency of [400, 2700]) expect(() => validate({ ...config, frequency })).toThrow();
  expect(receiverCenterHz('nbiot', 806000000, 8000000)).toBe(806250000);
  expect(
    deriveReceiver({ profileId: 'nbiot', frequency: 806, sampleRate: 8 } as never).decoder,
  ).toBe('nbiot');
  expect(
    deriveReceiver({ profileId: 'nbiot', frequency: 3500, sampleRate: 8 } as never).decoder,
  ).toBe('none');
});

test('NB-IoT spectrum reports bounded search statistics and the offset LO', () => {
  const spectrum = {
    version: 1,
    type: 'spectrum',
    synthetic: false,
    decoder: 'nbiot',
    frequencyHz: 806000000,
    centerFrequencyHz: 806250000,
    sampleRateHz: 8000000,
    fftSize: 2048,
    bins: Array(2048).fill(-70),
    droppedSamples: 0,
    queueDroppedSamples: 0,
    decodedFrames: 3,
    time: 1000,
    samples: 2048,
    firstSample: 0,
    endSample: 2048,
    displaySkipped: 0,
    packetQueueDrops: 0,
    syncCandidates: 10,
    crcFailures: 0,
    nbiotSyncs: 2,
    nbiotCells: 1,
    nbiotUnconfirmed: 0,
    nbiotSib1CrcFailures: 0,
    nbiotLost: 1,
  };
  const read = (event: unknown) => eventReader(() => {})(Buffer.from(JSON.stringify(event) + '\n'));
  expect(() => read(spectrum)).not.toThrow();
  for (const changes of [
    { nbiotSyncs: -1 },
    { nbiotCells: 0.5 },
    { nbiotLost: '1' },
    { decoder: 'lte' },
    { centerFrequencyHz: 806000000 },
  ])
    expect(() => read({ ...spectrum, ...changes })).toThrow();
});

test('NB-IoT broadcasts round-trip through the exported PDU and stay apart from LTE', () => {
  const frames = [
    decode(mibBytes, 'nbiot', { id: 1, time: 1, nbiotChannel: 'bcch-bch' }),
    decode(sib1Bytes, 'nbiot', { id: 2, time: 2, nbiotChannel: 'bcch-dl-sch' }),
    decode([8, 12, 0], 'lte', { id: 3, time: 3 }),
  ];
  const pcap = writePcap(frames);
  expect(new DataView(pcap.buffer).getUint32(20, true)).toBe(252);
  const restored = readPcap(pcap.buffer);
  expect(restored.map((f) => [f.protocol, f.nbiotChannel, f.bytes.length])).toEqual([
    ['nbiot', 'bcch-bch', 5],
    ['nbiot', 'bcch-dl-sch', 26],
    ['lte', undefined, 3],
  ]);
  expect(nbiotPduPrefix('bcch-dl-sch')).toHaveLength(32);
  expect(() => writePcap([{ ...frames[0], bytes: [1, 2, 3] }])).toThrow('NB-IoT');
  expect(() => writePcap([{ ...frames[1], bytes: [1, 2, 3] }])).toThrow('NB-IoT');
});

test('native RRC inspector decodes MIB-NB and SIB1-NB', async () => {
  const worker = createDissector();
  try {
    const dissect = async (bytes: number[], nbiotChannel: string) => {
      const result = await worker.dissect({
        frames: [{ protocol: 'nbiot', nbiotChannel, hasFcs: false, bytes, time: 1 }],
        selected: 0,
      });
      expect(result.warnings).toEqual([]);
      const fields = flattenFields(result.fields);
      expect(fields.every((f) => f.offset + f.length <= bytes.length)).toBe(true);
      return (filter: string) => fields.find((f) => f.filter === filter)?.value;
    };
    const mibValue = await dissect(mibBytes, 'bcch-bch');
    expect(mibValue('lte-rrc.schedulingInfoSIB1_r13')).toContain('8 NPDSCH repetitions');
    expect(mibValue('lte-rrc.systemInfoValueTag_r13')).toBe('3');
    const sib1Value = await dissect(sib1Bytes, 'bcch-dl-sch');
    expect(sib1Value('e212.mcc')).toContain('244');
    expect(sib1Value('lte-rrc.freqBandIndicator_r13')).toBe('20');
    await expect(
      worker.dissect({
        frames: [
          { protocol: 'nbiot', nbiotChannel: 'bcch-bch', hasFcs: false, bytes: [1, 2, 3], time: 1 },
        ],
        selected: 0,
      }),
    ).rejects.toThrow('NB-IoT MIB');
  } finally {
    worker.close();
  }
});

test('NB-IoT live and replay frames keep the cell, frame and CRC result', () => {
  for (const frame of [
    iqFrame(mib as unknown as NativePacket, 1),
    liveFrame(mib as unknown as NativePacket, 1, undefined),
  ])
    expect(frame).toMatchObject({
      protocol: 'nbiot',
      integrity: 'valid',
      source: 'NCellID 17',
      nbiotChannel: 'bcch-bch',
      nbiotCell: 17,
      nbiotSfn: 64,
      nbiotMode: 'standalone',
    });
  expect(iqFrame(sib1 as unknown as NativePacket, 2).summary).toBe('SIB1-NB · NCellID 17 · SFN 16');
});

test('NB-IoT carrier search: its own flag, rows with their carrier offset, the LO at the tuning', () => {
  const config = { decoder: 'nbiot', frequency: 806, sampleRate: 16, lna: 32, vga: 30 };
  expect(() => validate({ ...config, nbiotSearch: true })).not.toThrow();
  expect(() => validate({ ...config, nbiotSearch: 'yes' })).toThrow();
  expect(() => validate({ ...config, decoder: 'lte', nbiotSearch: true })).toThrow();
  expect(receiverCenterHz('nbiot', 806000000, 16000000, true)).toBe(806000000);
  const found = { ...mib, frequencyHz: 806000000, sampleRateHz: 16000000 };
  for (const offset of [-4600000, 0, 6300000])
    expect(validatePacket({ ...found, nbiotCarrierOffsetHz: offset })).toMatchObject({
      nbiotCarrierOffsetHz: offset,
    });
  // Off the 5 kHz grid, beyond the searched span, or not a whole number.
  for (const offset of [4602500, 6305000, -6400000, 0.5, '0'])
    expect(() => validatePacket({ ...found, nbiotCarrierOffsetHz: offset })).toThrow();
  // The carrier must itself be an NB-IoT frequency.
  expect(() =>
    validatePacket({ ...found, frequencyHz: 452000000, nbiotCarrierOffsetHz: -3000000 }),
  ).toThrow();
  // Only NB-IoT packets carry it.
  expect(() =>
    validatePacket({
      ...mib,
      protocol: 'lte',
      bytes: [8, 12, 0],
      ltePci: 1,
      ltePrb: 6,
      ltePorts: 1,
      lteSfn: 1,
      lteTdd: false,
      nbiotChannel: undefined,
      nbiotCell: undefined,
      nbiotSfn: undefined,
      nbiotSubframe: undefined,
      nbiotPorts: undefined,
      nbiotMode: undefined,
      nbiotCombinedSubframes: undefined,
      nbiotCfoHz: undefined,
      nbiotSnrDb: undefined,
      nbiotRsrpDb: undefined,
      nbiotRsrqDb: undefined,
      nbiotCarrierOffsetHz: 0,
    }),
  ).toThrow();
});

test('a carrier search passes --nbiot-search to the worker', () => {
  const { receiverArguments } = require('../electron/radio-arguments.cjs');
  const config = { decoder: 'nbiot', frequency: 806, sampleRate: 16, lna: 32, vga: 30 };
  expect(receiverArguments(config)).not.toContain('--nbiot-search');
  expect(receiverArguments({ ...config, nbiotSearch: true })).toContain('--nbiot-search');
});
