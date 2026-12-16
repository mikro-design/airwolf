import type { Field, Frame, NativePacket, RfidLink } from './types';

// UHF RFID, EPC Gen2 (GS1 EPC UHF Gen2 Air Interface / ISO/IEC 18000-63).
// Frames are bit strings, not octets: bytes hold the bits MSB first, padded
// with zeros, and rfidBits says how many there are. Fields therefore name
// their bit positions; each maps to the bytes that contain it.

export const RFID_MIN_MHZ = 840;
export const RFID_MAX_MHZ = 960;

export function rfidBitsOf(bytes: readonly number[], count?: number): number[] {
  const n = count ?? bytes.length * 8;
  const bits: number[] = [];
  for (let i = 0; i < n && i < bytes.length * 8; i++)
    bits.push((bytes[i >> 3] >> (7 - (i & 7))) & 1);
  return bits;
}
const value = (bits: readonly number[], at: number, width: number) =>
  bits.slice(at, at + width).reduce((v, b) => v * 2 + b, 0);
const hexOf = (bits: readonly number[], at: number, width: number) => {
  let out = '';
  for (let i = 0; i < width; i += 4) {
    const w = Math.min(4, width - i);
    out += (value(bits, at + i, w) << (4 - w)).toString(16).toUpperCase();
  }
  return out;
};

/** Gen2 CRC-5 register (x^5 + x^3 + 1, preset 01001) after the bits. */
export function rfidCrc5(bits: readonly number[]): number {
  let reg = 0b01001;
  for (const b of bits) {
    const top = (reg >> 4) & 1;
    reg = (reg << 1) & 0x1f;
    if (top ^ b) reg ^= 0b01001;
  }
  return reg;
}
/** Gen2 CRC-16 register (CCITT 0x1021, preset 0xFFFF) after the bits; over a
 * message and its (inverted) CRC it ends at 0x1D0F. */
export function rfidCrc16(bits: readonly number[]): number {
  let reg = 0xffff;
  for (const b of bits) {
    const top = (reg >> 15) & 1;
    reg = (reg << 1) & 0xffff;
    if (top ^ b) reg ^= 0x1021;
  }
  return reg;
}
const crc16Ok = (bits: readonly number[]) => bits.length > 16 && rfidCrc16(bits) === 0x1d0f;

/** Length of an extensible bit vector (EBV-8) at `at`, or 0 if it runs past the bits. */
function ebvLength(bits: readonly number[], at: number): number {
  for (let block = 0; block < 5; block++) {
    const start = at + 8 * block;
    if (start + 8 > bits.length) return 0;
    if (!bits[start]) return 8 * (block + 1);
  }
  return 0;
}
function ebvValue(bits: readonly number[], at: number, length: number): number {
  let v = 0;
  for (let i = at; i < at + length; i += 8) v = v * 128 + value(bits, i + 1, 7);
  return v;
}

export type RfidCheck = 'none' | 'crc5' | 'crc16';
/** A complete reader command: its name and CRC, or null for anything else. */
export function rfidCommand(bits: readonly number[]): { name: string; check: RfidCheck } | null {
  const n = bits.length;
  if (n < 4) return null;
  const crc = (name: string) => (crc16Ok(bits) ? { name, check: 'crc16' as const } : null);
  if (!bits[0] && !bits[1]) return n === 4 ? { name: 'QueryRep', check: 'none' } : null;
  if (!bits[0]) return n === 18 ? { name: 'ACK', check: 'none' } : null;
  const code4 = value(bits, 0, 4);
  if (code4 === 0x8)
    return n === 22 && rfidCrc5(bits) === 0 ? { name: 'Query', check: 'crc5' } : null;
  if (code4 === 0x9) return n === 9 ? { name: 'QueryAdjust', check: 'none' } : null;
  if (code4 === 0xa) {
    const pointer = ebvLength(bits, 12);
    if (!pointer || 12 + pointer + 8 > n) return null;
    const mask = value(bits, 12 + pointer, 8);
    return n === 12 + pointer + 8 + mask + 1 + 16 ? crc('Select') : null;
  }
  if (code4 === 0xb || n < 8) return null;
  const code8 = value(bits, 0, 8);
  if (code8 === 0xc0) return n === 8 ? { name: 'NAK', check: 'none' } : null;
  const pointer = (extra: number) => {
    const e = ebvLength(bits, 10);
    return e > 0 && n === 10 + e + extra + 32;
  };
  switch (code8) {
    case 0xc1:
      return n === 40 ? crc('Req_RN') : null;
    case 0xc2:
      return pointer(8) ? crc('Read') : null;
    case 0xc3:
      return pointer(16) ? crc('Write') : null;
    case 0xc4:
      return n === 59 ? crc('Kill') : null;
    case 0xc5:
      return n === 60 ? crc('Lock') : null;
    case 0xc6:
      return n === 56 ? crc('Access') : null;
    case 0xc7: {
      const e = ebvLength(bits, 10);
      if (!e || 10 + e + 8 > n) return null;
      return n === 10 + e + 8 + 16 * value(bits, 10 + e, 8) + 32 ? crc('BlockWrite') : null;
    }
    case 0xc8:
      return pointer(8) ? crc('BlockErase') : null;
  }
  if (n < 40) return null;
  const long = code8 >> 4 === 0xe;
  return crc(`0x${hexOf(bits, 0, long ? 16 : 8)}`);
}

/** Integrity from the bits: CRC-5/CRC-16 when the frame has one. */
export function rfidIntegrity(
  link: RfidLink | undefined,
  kind: string | undefined,
  bits: readonly number[],
): Frame['integrity'] {
  if (link === 'reader') {
    const command = rfidCommand(bits);
    return !command ? 'invalid' : command.check === 'none' ? 'unchecked' : 'valid';
  }
  if (kind === 'RN16') return bits.length === 16 ? 'unchecked' : 'invalid';
  return crc16Ok(bits) ? 'valid' : 'invalid';
}

/** One-line receive context for the inspector. */
export function rfidMetadata(frame: Frame): string {
  if (frame.rfidLink === 'reader')
    return [
      'Reader command',
      frame.rfidTariUs !== undefined ? `Tari ${frame.rfidTariUs.toFixed(2)} µs` : '',
      frame.rfidRtcalUs !== undefined ? `RTcal ${frame.rfidRtcalUs.toFixed(2)} µs` : '',
      frame.rfidTrcalUs !== undefined ? `TRcal ${frame.rfidTrcalUs.toFixed(2)} µs` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  return [
    'Tag reply',
    frame.rfidEncoding ?? '',
    frame.rfidBlfHz !== undefined ? `BLF ${(frame.rfidBlfHz / 1000).toFixed(1)} kHz` : '',
    frame.rfidPilot ? 'pilot tone' : '',
    frame.rfidEchoed ? 'echoed by ACK' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
export function rfidPacketMetadata(packet: NativePacket) {
  return packet.protocol === 'rfid'
    ? {
        rfidLink: packet.phy as RfidLink | undefined,
        rfidKind: packet.rfidKind,
        rfidBits: packet.rfidBits,
        rfidTariUs: packet.rfidTariUs,
        rfidRtcalUs: packet.rfidRtcalUs,
        rfidTrcalUs: packet.rfidTrcalUs,
        rfidBlfHz: packet.rfidBlfHz,
        rfidEncoding: packet.rfidEncoding,
        rfidPilot: packet.rfidPilot,
        rfidEchoed: packet.rfidEchoed,
      }
    : {};
}

const SESSION = ['S0', 'S1', 'S2', 'S3'];
const BANK = ['Reserved', 'EPC', 'TID', 'User'];
const SEL = ['All', 'All', '~SL', 'SL'];
const SELECT_TARGET = ['S0', 'S1', 'S2', 'S3', 'SL', 'RFU', 'RFU', 'RFU'];
const ENCODING = ['FM0', 'Miller-2', 'Miller-4', 'Miller-8'];
const ERRORS: Record<number, string> = {
  0x00: 'Other error',
  0x01: 'Not supported',
  0x02: 'Insufficient privileges',
  0x03: 'Memory overrun',
  0x04: 'Memory locked',
  0x05: 'Crypto suite error',
  0x06: 'Command not encapsulated',
  0x07: 'ResponseBuffer overflow',
  0x08: 'Security timeout',
  0x0b: 'Insufficient power',
  0x0f: 'Non-specific error',
};
// EPC Tag Data Standard headers this inspector names.
const EPC_HEADERS: Record<number, string> = {
  0x30: 'SGTIN-96',
  0x31: 'SSCC-96',
  0x32: 'SGLN-96',
  0x33: 'GRAI-96',
  0x34: 'GIAI-96',
  0x35: 'GID-96',
};
// SGTIN-96 partition: company prefix bits/digits, item reference bits/digits.
const SGTIN_PARTITION: [number, number, number, number][] = [
  [40, 12, 4, 1],
  [37, 11, 7, 2],
  [34, 10, 10, 3],
  [30, 9, 14, 4],
  [27, 8, 17, 5],
  [24, 7, 20, 6],
  [20, 6, 24, 7],
];
function bigValue(bits: readonly number[], at: number, width: number): bigint {
  let v = 0n;
  for (let i = at; i < at + width; i++) v = v * 2n + BigInt(bits[i]);
  return v;
}
/** SGTIN-96 (EPC Tag Data Standard): GTIN-14 with its check digit and serial. */
export function sgtin96(
  epc: readonly number[],
): { filter: number; gtin: string; serial: string } | null {
  if (epc.length !== 96 || value(epc, 0, 8) !== 0x30) return null;
  const partition = value(epc, 11, 3);
  if (partition > 6) return null;
  const [companyBits, companyDigits, itemBits, itemDigits] = SGTIN_PARTITION[partition];
  const company = bigValue(epc, 14, companyBits).toString().padStart(companyDigits, '0');
  const item = bigValue(epc, 14 + companyBits, itemBits)
    .toString()
    .padStart(itemDigits, '0');
  if (company.length !== companyDigits || item.length !== itemDigits) return null;
  const body = item[0] + company + item.slice(1);
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(body[12 - i]) * (i % 2 === 0 ? 3 : 1);
  return {
    filter: value(epc, 8, 3),
    gtin: body + String((10 - (sum % 10)) % 10),
    serial: bigValue(epc, 58, 38).toString(),
  };
}

export function rfidSummary(
  frame: Frame,
  meta: Pick<
    Frame,
    | 'rfidLink'
    | 'rfidKind'
    | 'rfidBits'
    | 'rfidTariUs'
    | 'rfidRtcalUs'
    | 'rfidTrcalUs'
    | 'rfidBlfHz'
    | 'rfidEncoding'
    | 'rfidPilot'
    | 'rfidEchoed'
  >,
): Frame {
  const bits = rfidBitsOf(frame.bytes, meta.rfidBits);
  const link = meta.rfidLink;
  const command = link === 'reader' ? rfidCommand(bits) : null;
  const kind = meta.rfidKind ?? command?.name ?? 'Frame';
  const result: Frame = {
    ...frame,
    hasFcs: false,
    type: kind,
    source: link === 'tag' ? 'Tag' : link === 'reader' ? 'Reader' : '—',
    destination: link === 'tag' ? 'Reader' : link === 'reader' ? 'Tags' : '—',
    fields: [],
    warnings: [...frame.warnings],
    ...meta,
    rfidKind: kind,
    rfidBits: bits.length,
  };
  result.integrity = rfidIntegrity(link, kind, bits);
  const field = (
    id: string,
    name: string,
    at: number,
    width: number,
    text: string,
    layer: Field['layer'] = 'mac',
  ) =>
    result.fields.push({
      id: `rfid-${id}`,
      name,
      value: `${text} · bit${width === 1 ? '' : 's'} ${width === 1 ? at : `${at}–${at + width - 1}`}`,
      offset: at >> 3,
      length: Math.max(1, ((at + width + 7) >> 3) - (at >> 3)),
      layer,
    });
  const bitsText = (at: number, width: number) => bits.slice(at, at + width).join('');
  const crc16Field = () => {
    if (bits.length < 16) return;
    const received = value(bits, bits.length - 16, 16);
    const calculated = rfidCrc16(bits.slice(0, -16)) ^ 0xffff;
    const word = (n: number) => `0x${n.toString(16).padStart(4, '0').toUpperCase()}`;
    result.checksum = {
      received: word(received),
      calculated: word(calculated),
      algorithm: 'Gen2 CRC-16',
    };
    field(
      'crc16',
      'CRC-16',
      bits.length - 16,
      16,
      `${word(received)} · ${received === calculated ? 'valid' : 'invalid'}`,
      'check',
    );
  };
  const rn = (at: number, name = 'RN16 / handle') => {
    field('rn', name, at, 16, `0x${hexOf(bits, at, 16)}`);
    return `0x${hexOf(bits, at, 16)}`;
  };
  const summary: string[] = [];
  const pointer = (at: number) => {
    const e = ebvLength(bits, at);
    if (!e) return { length: 0, value: 0 };
    return { length: e, value: ebvValue(bits, at, e) };
  };

  if (link === 'reader' && command) {
    const name = command.name;
    const codeWidth =
      name === 'QueryRep' || name === 'ACK'
        ? 2
        : name === 'Query' || name === 'QueryAdjust' || name === 'Select'
          ? 4
          : name.startsWith('0xE')
            ? 16
            : 8;
    field('code', 'Command code', 0, codeWidth, `${bitsText(0, codeWidth)} · ${name}`);
    if (name === 'Query') {
      const dr = bits[4] ? '64/3' : '8';
      const m = ENCODING[value(bits, 5, 2)];
      field('dr', 'Divide ratio (DR)', 4, 1, dr);
      field('m', 'Tag encoding (M)', 5, 2, m);
      field('trext', 'Pilot tone (TRext)', 7, 1, bits[7] ? 'yes' : 'no');
      field('sel', 'Sel', 8, 2, SEL[value(bits, 8, 2)]);
      field('session', 'Session', 10, 2, SESSION[value(bits, 10, 2)]);
      field('target', 'Target', 12, 1, bits[12] ? 'B' : 'A');
      field('q', 'Q', 13, 4, `${value(bits, 13, 4)} · ${2 ** value(bits, 13, 4)} slots`);
      const received = value(bits, 17, 5),
        calculated = rfidCrc5(bits.slice(0, 17));
      result.checksum = {
        received: `0x${received.toString(16).padStart(2, '0').toUpperCase()}`,
        calculated: `0x${calculated.toString(16).padStart(2, '0').toUpperCase()}`,
        algorithm: 'Gen2 CRC-5',
      };
      field(
        'crc5',
        'CRC-5',
        17,
        5,
        `${result.checksum.received} · ${received === calculated ? 'valid' : 'invalid'}`,
        'check',
      );
      summary.push(
        `DR ${dr}`,
        m,
        `Q ${value(bits, 13, 4)}`,
        SESSION[value(bits, 10, 2)],
        bits[12] ? 'B' : 'A',
      );
      if (meta.rfidTrcalUs) {
        const blf = (bits[4] ? 64 / 3 : 8) / (meta.rfidTrcalUs * 1e-6);
        summary.push(`BLF ${(blf / 1000).toFixed(0)} kHz`);
      }
    } else if (name === 'QueryRep') {
      field('session', 'Session', 2, 2, SESSION[value(bits, 2, 2)]);
      summary.push(SESSION[value(bits, 2, 2)]);
    } else if (name === 'QueryAdjust') {
      field('session', 'Session', 4, 2, SESSION[value(bits, 4, 2)]);
      const updn = value(bits, 6, 3);
      const text =
        updn === 0b110 ? 'Q + 1' : updn === 0b011 ? 'Q − 1' : updn === 0 ? 'Q unchanged' : 'RFU';
      field('updn', 'UpDn', 6, 3, text);
      summary.push(SESSION[value(bits, 4, 2)], text);
      result.destination = 'Tags';
    } else if (name === 'ACK') {
      const v = rn(2, 'RN16');
      result.destination = `RN ${v}`;
      summary.push(`RN16 ${v}`);
    } else if (name === 'Select') {
      field('target', 'Target', 4, 3, SELECT_TARGET[value(bits, 4, 3)]);
      field('action', 'Action', 7, 3, String(value(bits, 7, 3)));
      field('bank', 'Memory bank', 10, 2, BANK[value(bits, 10, 2)]);
      const p = pointer(12);
      field('pointer', 'Pointer (EBV)', 12, p.length, `bit ${p.value}`);
      const length = value(bits, 12 + p.length, 8);
      field('length', 'Mask length', 12 + p.length, 8, `${length} bits`);
      if (length)
        field(
          'mask',
          'Mask',
          20 + p.length,
          length,
          `0x${hexOf(bits, 20 + p.length, length)}`,
          'payload',
        );
      field(
        'truncate',
        'Truncate',
        20 + p.length + length,
        1,
        bits[20 + p.length + length] ? 'yes' : 'no',
      );
      crc16Field();
      summary.push(`${BANK[value(bits, 10, 2)]} bit ${p.value}`, `${length}-bit mask`);
    } else if (
      ['Req_RN', 'Read', 'Write', 'Kill', 'Lock', 'Access', 'BlockWrite', 'BlockErase'].includes(
        name,
      )
    ) {
      let at = 8;
      if (['Read', 'Write', 'BlockWrite', 'BlockErase'].includes(name)) {
        field('bank', 'Memory bank', 8, 2, BANK[value(bits, 8, 2)]);
        const p = pointer(10);
        field('pointer', 'Word pointer (EBV)', 10, p.length, String(p.value));
        at = 10 + p.length;
        summary.push(`${BANK[value(bits, 8, 2)]} word ${p.value}`);
        if (name !== 'Write') {
          const count = value(bits, at, 8);
          field('count', 'Word count', at, 8, count ? String(count) : '0 · to the end of the bank');
          summary.push(count ? `${count} word${count === 1 ? '' : 's'}` : 'whole bank');
          at += 8;
          if (name === 'BlockWrite' && count) {
            field('data', 'Data', at, 16 * count, `0x${hexOf(bits, at, 16 * count)}`, 'payload');
            at += 16 * count;
          }
        } else {
          field('data', 'Data (cover-coded)', at, 16, `0x${hexOf(bits, at, 16)}`, 'payload');
          at += 16;
        }
      } else if (name === 'Kill' || name === 'Access') {
        field(
          'password',
          'Password half (cover-coded)',
          8,
          16,
          `0x${hexOf(bits, 8, 16)}`,
          'payload',
        );
        at = 24;
        if (name === 'Kill') {
          field('rfu', 'RFU / recommissioning', 24, 3, bitsText(24, 3));
          at = 27;
        }
      } else if (name === 'Lock') {
        field('payload', 'Lock payload', 8, 20, `0x${hexOf(bits, 8, 20)}`, 'payload');
        at = 28;
      }
      const handle = rn(at, name === 'Req_RN' ? 'RN16 / handle' : 'Handle');
      result.destination = `RN ${handle}`;
      crc16Field();
    } else if (command.check === 'crc16') {
      crc16Field();
      result.warnings.push(`Command ${name} is not decoded beyond its code; its CRC-16 is valid.`);
    }
    result.summary = [name, ...summary].join(' · ');
  } else if (link === 'tag') {
    if (kind === 'RN16') {
      const v = rn(0, 'RN16');
      result.source = `RN ${v}`;
      result.summary = `RN16 ${v}${meta.rfidEchoed ? ' · echoed by ACK' : ''}`;
      result.warnings.push(
        meta.rfidEchoed
          ? 'An RN16 has no CRC; the reader’s next ACK repeated it.'
          : 'An RN16 has no CRC; listed because every chip looked clean.',
      );
    } else if (kind === 'EPC' && bits.length >= 32) {
      const words = value(bits, 0, 5),
        xi = bits[6],
        toggle = bits[7];
      field('pc-length', 'PC · EPC length', 0, 5, `${words} word${words === 1 ? '' : 's'}`);
      field('pc-umi', 'PC · User memory', 5, 1, bits[5] ? 'yes' : 'no');
      field('pc-xi', 'PC · XPC follows', 6, 1, xi ? 'yes' : 'no');
      field(
        'pc-t',
        'PC · Numbering system',
        7,
        9,
        toggle
          ? `ISO · AFI 0x${hexOf(bits, 8, 8)}`
          : `GS1 EPC · attribute bits 0x${hexOf(bits, 8, 8)}`,
      );
      const extra = bits.length - 32 - 16 * words;
      if (extra >= 16) field('xpc', 'XPC', 16, extra, `0x${hexOf(bits, 16, extra)}`);
      const at = 16 + Math.max(0, extra);
      const epc = bits.slice(at, at + 16 * words);
      const epcHex = hexOf(bits, at, 16 * words);
      field('epc', 'EPC', at, 16 * words, epcHex, 'payload');
      const header = words ? EPC_HEADERS[value(epc, 0, 8)] : undefined;
      const sg = sgtin96(epc);
      if (sg) {
        field(
          'sgtin',
          'SGTIN-96',
          at,
          96,
          `GTIN ${sg.gtin} · serial ${sg.serial} · filter ${sg.filter}`,
          'application',
        );
      } else if (header)
        field(
          'epc-header',
          'EPC header',
          at,
          8,
          `0x${hexOf(epc, 0, 8)} · ${header}`,
          'application',
        );
      crc16Field();
      result.source = epcHex ? `EPC ${epcHex}` : 'Tag';
      result.summary = [
        `EPC ${epcHex || '(empty)'}`,
        sg ? `GTIN ${sg.gtin} serial ${sg.serial}` : header,
      ]
        .filter(Boolean)
        .join(' · ');
    } else if (kind === 'Handle' && bits.length === 32) {
      const v = rn(0, 'Handle');
      result.source = `RN ${v}`;
      crc16Field();
      result.summary = `Handle ${v}`;
    } else if (kind === 'Data' && bits.length >= 49) {
      field('header', 'Header', 0, 1, 'success');
      const words = (bits.length - 33) / 16;
      field('data', 'Memory words', 1, 16 * words, hexOf(bits, 1, 16 * words), 'payload');
      const v = rn(1 + 16 * words, 'Handle');
      result.source = `RN ${v}`;
      crc16Field();
      result.summary = `${words} word${words === 1 ? '' : 's'} · ${hexOf(bits, 1, Math.min(16 * words, 64))}${words > 4 ? '…' : ''}`;
    } else if (kind === 'Error' && bits.length === 41) {
      field('header', 'Header', 0, 1, 'error');
      const code = value(bits, 1, 8);
      field(
        'error',
        'Error code',
        1,
        8,
        `0x${code.toString(16).padStart(2, '0').toUpperCase()} · ${ERRORS[code] ?? 'RFU'}`,
      );
      const v = rn(9, 'Handle');
      result.source = `RN ${v}`;
      crc16Field();
      result.summary = `Error · ${ERRORS[code] ?? `code 0x${code.toString(16)}`}`;
    } else {
      result.summary = `${kind} · ${bits.length} bits`;
      result.warnings.push('Reply bits do not match their kind.');
    }
  } else {
    result.summary = `${bits.length} bits`;
    result.warnings.push(link ? 'Not a complete Gen2 command.' : 'Link (reader or tag) unknown.');
  }
  if (result.integrity === 'invalid') result.warnings.push('CRC incorrect or frame incomplete.');
  return result;
}
