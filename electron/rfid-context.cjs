// SPDX-License-Identifier: BSD-3-Clause
'use strict';
// UHF RFID (EPC Gen2 / ISO/IEC 18000-63) receive settings and packet checks.
// A packet is a bit string: bytes hold rfidBits bits MSB first, zero-padded.
// The native receiver publishes reader commands that parse completely and tag
// replies that pass their CRC-16 (an RN16 has none); each is checked again here.
const RATES = [8000000, 10000000, 16000000, 20000000];
const MIN_HZ = 840000000;
const MAX_HZ = 960000000;
const KEYS = [
  'rfidKind',
  'rfidBits',
  'rfidTariUs',
  'rfidRtcalUs',
  'rfidTrcalUs',
  'rfidBlfHz',
  'rfidEncoding',
  'rfidPilot',
  'rfidEchoed',
];
// Longest frames: BlockWrite of 255 words (reader) and a 32-word Read reply (tag).
const MAX_READER_BITS = 10 + 40 + 8 + 16 * 255 + 32;
const MAX_TAG_BITS = 16 + 32 + 16 * 31 + 16;
// Commands with no CRC, by exact length; the rest carry CRC-5 (Query) or CRC-16.
const UNCHECKED = { QueryRep: 4, NAK: 8, QueryAdjust: 9, ACK: 18 };
const NAMED = [
  'Query',
  'Select',
  'Req_RN',
  'Read',
  'Write',
  'Kill',
  'Lock',
  'Access',
  'BlockWrite',
  'BlockErase',
];
const REPLIES = { RN16: [16, 16], EPC: [32, MAX_TAG_BITS], Handle: [32, 32], Error: [41, 41] };

function validTuning(frequencyHz, sampleRateHz) {
  return (
    Number.isSafeInteger(frequencyHz) &&
    frequencyHz >= MIN_HZ &&
    frequencyHz <= MAX_HZ &&
    RATES.includes(sampleRateHz)
  );
}
function bitsOf(bytes, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push((bytes[i >> 3] >> (7 - (i & 7))) & 1);
  return out;
}
function crc(bits, width, poly, preset) {
  const top = 1 << (width - 1),
    mask = (1 << width) - 1;
  let reg = preset;
  for (const b of bits) {
    const t = reg & top ? 1 : 0;
    reg = (reg << 1) & mask;
    if (t ^ b) reg ^= poly;
  }
  return reg;
}
const crc16Ok = (bits) => bits.length > 16 && crc(bits, 16, 0x1021, 0xffff) === 0x1d0f;
const crc5Ok = (bits) => crc(bits, 5, 0b01001, 0b01001) === 0;

function validateRfidPacket(event) {
  const n = event.rfidBits;
  const reader = event.phy === 'reader';
  if (
    !['reader', 'tag'].includes(event.phy) ||
    !validTuning(event.frequencyHz, event.sampleRateHz) ||
    event.channel !== 0 ||
    !Number.isInteger(n) ||
    n < 4 ||
    n > (reader ? MAX_READER_BITS : MAX_TAG_BITS) ||
    event.bytes.length !== (n + 7) >> 3 ||
    (n & 7 && event.bytes.at(-1) & (0xff >> (n & 7))) ||
    typeof event.rfidKind !== 'string'
  )
    throw new Error('Invalid UHF RFID packet metadata');
  const bits = bitsOf(event.bytes, n);
  const kind = event.rfidKind;
  if (reader) {
    const timing = [
      ['rfidTariUs', 5, 28],
      ['rfidRtcalUs', 12, 90],
    ];
    if (
      timing.some(([k, lo, hi]) => !Number.isFinite(event[k]) || event[k] < lo || event[k] > hi) ||
      (kind === 'Query'
        ? !Number.isFinite(event.rfidTrcalUs) ||
          event.rfidTrcalUs < 1.05 * event.rfidRtcalUs ||
          event.rfidTrcalUs > 3.2 * event.rfidRtcalUs
        : event.rfidTrcalUs !== undefined) ||
      ['rfidBlfHz', 'rfidEncoding', 'rfidPilot', 'rfidEchoed'].some((k) => event[k] !== undefined)
    )
      throw new Error('Invalid UHF RFID reader timing');
    const unchecked = UNCHECKED[kind];
    const code = bits.slice(0, 8).join('');
    const named = NAMED.includes(kind) || /^0x(?:C[9A-F]|[DF][0-9A-F]|E[0-9A-F]{3})$/.test(kind);
    if (
      unchecked !== undefined
        ? n !== unchecked || event.integrity !== 'unchecked'
        : !named ||
          event.integrity !== 'valid' ||
          (kind === 'Query'
            ? n !== 22 || code.slice(0, 4) !== '1000' || !crc5Ok(bits)
            : !crc16Ok(bits) ||
              (kind.startsWith('0x') &&
                (n < 40 || kind.slice(2) !== bitsHex(bits, kind.length === 4 ? 8 : 16))))
    )
      throw new Error('Invalid UHF RFID command');
    return;
  }
  const range = REPLIES[kind] ?? (kind === 'Data' ? [49, MAX_TAG_BITS] : undefined);
  if (
    !range ||
    n < range[0] ||
    n > range[1] ||
    !Number.isFinite(event.rfidBlfHz) ||
    event.rfidBlfHz < 15000 ||
    event.rfidBlfHz > 1250000 ||
    !['FM0', 'Miller-2', 'Miller-4', 'Miller-8'].includes(event.rfidEncoding) ||
    typeof event.rfidPilot !== 'boolean' ||
    (event.rfidEchoed !== undefined && (event.rfidEchoed !== true || kind !== 'RN16')) ||
    ['rfidTariUs', 'rfidRtcalUs', 'rfidTrcalUs'].some((k) => event[k] !== undefined) ||
    (kind === 'RN16'
      ? event.integrity !== 'unchecked'
      : event.integrity !== 'valid' ||
        !crc16Ok(bits) ||
        (kind === 'Data' && (bits[0] || (n - 33) % 16)) ||
        (kind === 'Error' && !bits[0]) ||
        (kind === 'EPC' && n - 32 - 16 * bitsValue(bits, 0, 5) < 0))
  )
    throw new Error('Invalid UHF RFID reply');
}
function bitsValue(bits, at, width) {
  return bits.slice(at, at + width).reduce((v, b) => v * 2 + b, 0);
}
function bitsHex(bits, width) {
  return bitsValue(bits, 0, width)
    .toString(16)
    .toUpperCase()
    .padStart(width / 4, '0');
}
function rejectRfidMetadata(event) {
  if (KEYS.some((k) => event[k] !== undefined))
    throw new Error('UHF RFID metadata requires RFID decoding');
}
module.exports = {
  MIN_HZ,
  MAX_HZ,
  validTuning,
  validateRfidPacket,
  rejectRfidMetadata,
  crc16Ok,
  crc5Ok,
};
