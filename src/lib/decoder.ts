import { gpsSummary } from './gps';
import { loraSummary } from './lora-capture';
import { lteSummary } from './lte';
import { nrSummary } from './nr';
import { nbiotSummary } from './nbiot';
import { dissectWpan, fcs32 } from './wpan';
import { wifiCrc32, wifiSummary } from './wifi';
import { uwbFrequency } from './uwb';
import type { Field, Frame, Protocol, UwbInfo } from './types';
import { textRuns, utf8Text } from './text';
import { dissectEnOcean } from './enocean';
import { dissectEnOcean2 } from './enocean2';
import { bleFrequency } from './receiver';
import { esbSummary } from './esb';
import { customSummary, type CustomSettings } from './custom-format';
import { dsrcSummary } from './dsrc';
import { rfidSummary } from './rfid';

// Largest frame of any family: a non-aggregated HT MPDU with a 7935-octet A-MSDU.
export const MAX_FRAME_BYTES = 8192;
// A repaired DSRC uplink frame passes its FCS only after flipping weak
// decisions; a repair can yield a wrong frame (~5x the FCS's own miss rate),
// so it is never labelled plainly "correct".
export const integrityLabel = (
  frame: Pick<Frame, 'protocol' | 'integrity' | 'checksum'> & { fecErrors?: number },
) =>
  frame.protocol === 'dsrc' && frame.integrity === 'valid' && frame.fecErrors
    ? `FCS correct after repair · ${frame.fecErrors === 1 ? '1 weak bit' : `${frame.fecErrors} weak bits`} flipped`
    : `${frame.protocol === 'gps' ? 'Parity' : frame.protocol === 'enocean' ? (frame.checksum?.algorithm.startsWith('CRC') ? 'CRC' : 'Checksum') : frame.protocol === 'ble' || frame.protocol === 'lte' || frame.protocol === 'nr' || frame.protocol === 'nbiot' || frame.protocol === 'lora' || frame.protocol === 'enocean2' || frame.protocol === 'esb' || frame.protocol === 'custom' || frame.protocol === 'rfid' ? 'CRC' : 'FCS'} ${frame.integrity === 'valid' ? 'correct' : frame.integrity === 'invalid' ? 'incorrect' : 'not checked'}`;
// Field-tree heading for a frame without a native dissection.
export const protocolHeading: Record<Protocol, string> = {
  zigbee: 'IEEE 802.15.4 · MAC frame',
  '15p4': 'IEEE 802.15.4 · MAC frame',
  uwb: 'IEEE 802.15.4 HRP UWB · MAC frame',
  ble: 'Bluetooth LE · Link layer',
  enocean: 'EnOcean · ERP1 radio subtelegram',
  enocean2: 'EnOcean · ERP2 radio frame',
  wifi: 'IEEE 802.11 · MAC frame',
  lte: 'LTE · transport block',
  nr: '5G NR · BCCH-BCH (MIB)',
  nbiot: 'NB-IoT · broadcast (MIB-NB / SIB1-NB)',
  lora: 'LoRa · PHY payload',
  gps: 'GPS L1 C/A · navigation subframe',
  esb: 'Nordic Enhanced ShockBurst · frame',
  dsrc: 'CEN DSRC · MAC frame',
  rfid: 'UHF RFID · EPC Gen2',
  custom: 'Custom GFSK · user-defined frame',
};
export const hex = (n: number, width = 2) => n.toString(16).padStart(width, '0').toUpperCase();
export function crc16(bytes: ArrayLike<number>): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0x8408 : 0);
  }
  return crc;
}
export function bleCrc(bytes: number[], crc = 0x555555): number[] {
  for (const byte of bytes)
    for (let bit = 0; bit < 8; bit++) {
      const feedback = ((crc >>> 23) ^ (byte >>> bit)) & 1;
      crc = (crc << 1) & 0xffffff;
      if (feedback) crc ^= 0x65b;
    }
  const reverse = (n: number) => {
    let v = 0;
    for (let i = 0; i < 8; i++) v = (v << 1) | ((n >>> i) & 1);
    return v;
  };
  return [reverse(crc >>> 16), reverse(crc >>> 8), reverse(crc)];
}
interface Meta {
  id: number;
  time: number;
  channel?: number | null;
  rssi?: number | null;
  origin?: 'demo' | 'import' | 'live';
  fcs?: boolean;
  /** 802.15.4: the FCS is the 4-octet CRC-32. */
  fcs32?: boolean;
  crcInit?: number;
  // The CRC init was recovered from the connection's own traffic, not read
  // from a CONNECT_IND (native connection discovery).
  bleDiscovered?: boolean;
  bleRole?: Frame['bleRole'];
  bleAuxType?: Frame['bleAuxType'];
  periodicEvent?: number;
  lteChannel?: Frame['lteChannel'];
  nbiotChannel?: Frame['nbiotChannel'];
  lteRnti?: Frame['lteRnti'];
  lora?: Frame['lora'];
  esbRate?: Frame['esbRate'];
  esbAddressWidth?: number;
  esbCrcBytes?: number;
  fecErrors?: number;
  dsrcLink?: Frame['dsrcLink'];
  dsrcSubcarrierHz?: number;
  rfidLink?: Frame['rfidLink'];
  rfidKind?: string;
  rfidBits?: number;
  rfidTariUs?: number;
  rfidRtcalUs?: number;
  rfidTrcalUs?: number;
  rfidBlfHz?: number;
  rfidEncoding?: Frame['rfidEncoding'];
  rfidPilot?: boolean;
  rfidEchoed?: boolean;
  customFormat?: CustomSettings;
  customSyncErrors?: number;
  uwb?: UwbInfo;
}
/** Flag a frame the native receiver published only because malformed-frame
 * reception was enabled: its checksum holds, its header breaks a format rule. */
export function markMalformed(frame: Frame, reason: string | undefined): Frame {
  if (!reason) return frame;
  return {
    ...frame,
    malformed: reason,
    warnings: [...frame.warnings, `Non-conformant frame (checksum valid): ${reason}.`],
  };
}
export function decode(bytes: number[], protocol: Protocol, meta: Meta): Frame {
  if (bytes.length > MAX_FRAME_BYTES || bytes.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    throw new Error('Invalid frame bytes');
  const frame: Frame = {
    id: meta.id,
    time: meta.time,
    protocol,
    channel: meta.channel ?? null,
    frequency: null,
    rssi: meta.rssi ?? null,
    bytes,
    fields: [],
    source: '—',
    destination: '—',
    type: 'Unknown',
    summary: '',
    hasFcs: protocol !== 'ble' && meta.fcs !== false,
    integrity: 'unchecked',
    warnings: [],
    origin: meta.origin ?? 'import',
    ...(protocol === 'ble'
      ? { bleRole: meta.bleRole, bleAuxType: meta.bleAuxType, periodicEvent: meta.periodicEvent }
      : {}),
    ...(protocol === 'lte' ? { lteChannel: meta.lteChannel } : {}),
    ...(protocol === 'nbiot' ? { nbiotChannel: meta.nbiotChannel ?? 'bcch-bch' } : {}),
    ...(protocol === 'uwb' && meta.uwb ? { uwb: meta.uwb } : {}),
    ...(meta.fcs32 && (protocol === 'uwb' || protocol === '15p4' || protocol === 'zigbee')
      ? { fcs32: true }
      : {}),
  };
  if (protocol === 'gps') return gpsSummary(frame);
  if (protocol === 'lora') return loraSummary(frame, meta.lora);
  if (protocol === 'esb') return esbSummary(frame, meta);
  if (protocol === 'custom')
    return customSummary({ ...frame, customSyncErrors: meta.customSyncErrors }, meta.customFormat);
  if (protocol === 'dsrc') return dsrcSummary(frame, meta);
  if (protocol === 'rfid') return rfidSummary(frame, meta);
  if (protocol === 'lte') return lteSummary(frame);
  if (protocol === 'nr') return nrSummary(frame);
  if (protocol === 'nbiot') return nbiotSummary(frame);
  if (protocol === 'wifi') return wifiSummary(frame);
  if (protocol === 'enocean') return dissectEnOcean(frame);
  if (protocol === 'enocean2') return dissectEnOcean2(frame);
  const raw = (data: number[]) => data.map((n) => hex(n)).join(' ');
  const advertising = bytes.slice(0, 4).join(',') === '214,190,137,142';
  const periodic = protocol === 'ble' && meta.bleRole === 'periodic-advertising';
  const crcInit = advertising ? 0x555555 : meta.crcInit;
  const validInit = Number.isInteger(crcInit) && crcInit! >= 0 && crcInit! <= 0xffffff;
  if (protocol === 'ble' && validInit) frame.crcInit = crcInit;
  // Integrity is independent of whether upper-layer field parsing succeeds.
  if (
    protocol === 'ble' &&
    bytes.length >= 9 &&
    validInit &&
    bytes[5] + 9 + (!advertising && !periodic && bytes[4] & 0x20 ? 1 : 0) === bytes.length
  ) {
    frame.checksum = {
      received: raw(bytes.slice(-3)),
      calculated: raw(bleCrc(bytes.slice(4, -3), crcInit)),
      algorithm: `CRC-24/BLE · ${periodic ? 'periodic advertising' : advertising ? 'advertising' : 'connection'} init 0x${hex(crcInit!, 6)}${!advertising && !periodic && meta.bleDiscovered ? ' (inferred: recovered from this connection’s traffic, no CONNECT_IND seen)' : ''}`,
    };
  } else if (protocol !== 'ble' && frame.hasFcs && fcs32(frame) && bytes.length >= 5) {
    const received =
      (bytes.at(-4)! | (bytes.at(-3)! << 8) | (bytes.at(-2)! << 16) | (bytes.at(-1)! << 24)) >>> 0;
    frame.checksum = {
      received: `0x${hex(received, 8)}`,
      calculated: `0x${hex(wifiCrc32(bytes.slice(0, -4)), 8)}`,
      algorithm: 'CRC-32 · IEEE 802.15.4 4-octet FCS',
    };
  } else if (protocol !== 'ble' && frame.hasFcs && bytes.length >= 3) {
    frame.checksum = {
      received: `0x${hex(bytes.at(-2)! | (bytes.at(-1)! << 8), 4)}`,
      calculated: `0x${hex(crc16(bytes.slice(0, -2)), 4)}`,
      algorithm: 'CRC-16/KERMIT · IEEE 802.15.4 FCS',
    };
  }
  if (frame.checksum)
    frame.integrity = frame.checksum.received === frame.checksum.calculated ? 'valid' : 'invalid';
  if (frame.channel !== null)
    frame.frequency =
      protocol === 'ble'
        ? bleFrequency(frame.channel)
        : protocol === 'uwb'
          ? uwbFrequency(frame.channel)
          : 2405 + (frame.channel - 11) * 5;
  const field = (
    id: string,
    name: string,
    value: string,
    offset: number,
    length: number,
    layer: Field['layer'] = 'mac',
  ) => {
    const f: Field = { id, name, value, offset, length, layer };
    frame.fields.push(f);
    return f;
  };
  const preview = (f: Field, start: number, end: number) => {
    f.text = textRuns(bytes.slice(start, end), start);
    if (f.text.length)
      f.value += ` · Possible text: ${f.text.map((t) => JSON.stringify(t.value)).join(' / ')}`;
  };
  const need = (offset: number, count: number, end = bytes.length) => {
    if (offset + count > end)
      throw new Error(`Truncated frame at byte ${offset}: expected ${count} bytes`);
  };
  const u16 = (offset: number) => {
    need(offset, 2);
    return bytes[offset] | (bytes[offset + 1] << 8);
  };
  const addr = (offset: number, count: number) => {
    need(offset, count);
    return (
      '0x' +
      bytes
        .slice(offset, offset + count)
        .reverse()
        .map((n) => hex(n))
        .join('')
    );
  };
  try {
    if (protocol === 'ble') {
      need(0, 9);
      field('access', 'Access address', addr(0, 4), 0, 4);
      if (periodic) {
        if (
          advertising ||
          frame.channel === null ||
          frame.channel < 0 ||
          frame.channel > 36 ||
          bytes[4] !== 7 ||
          !bytes[5] ||
          bytes.length !== bytes[5] + 9 ||
          bytes[6] >> 6 ||
          (meta.bleAuxType !== undefined && !['aux-sync', 'aux-chain'].includes(meta.bleAuxType))
        )
          throw new Error('Invalid periodic advertising context or PDU');
        frame.source = `Train ${addr(0, 4)}`;
        if (!validInit) frame.warnings.push('Periodic CRC init unavailable; CRC not checked.');
        if (!meta.bleAuxType)
          frame.warnings.push(
            'Periodic advertising subtype is unresolved; no sync or chain identity is inferred.',
          );
      }
      if (!advertising && !periodic) {
        const header = bytes[4],
          llid = header & 3,
          length = bytes[5],
          cte = !!(header & 0x20);
        if (!llid) throw new Error('Reserved BLE data LLID');
        if (bytes.length !== length + 9 + (cte ? 1 : 0))
          throw new Error('Invalid BLE data PDU length');
        frame.type =
          llid === 3
            ? 'LL Control'
            : !length
              ? 'LL Empty'
              : llid === 2
                ? 'LL Data start'
                : 'LL Data continuation';
        const control = field('fc', 'Data PDU header', frame.type, 4, 1);
        control.children = [
          ['llid', 'LLID', llid],
          ['nesn', 'NESN', (header >> 2) & 1],
          ['sn', 'SN', (header >> 3) & 1],
          ['md', 'More data', (header >> 4) & 1],
          ['cp', 'CTE present', Number(cte)],
        ].map(([id, name, value]) => ({
          id: String(id),
          name: String(name),
          value: String(value),
          offset: 4,
          length: 1,
          layer: 'mac',
        }));
        field('length', 'Payload length', `${length} bytes`, 5, 1);
        if (cte) field('cte', 'CTEInfo', `0x${hex(bytes[6])} · ${(bytes[6] & 31) * 8} µs`, 6, 1);
        if (length)
          field(
            'payload',
            'Payload / MIC (raw)',
            raw(bytes.slice(cte ? 7 : 6, -3)),
            cte ? 7 : 6,
            length,
            'payload',
          );
        if (!validInit) frame.warnings.push('Connection CRC init unavailable; CRC not checked.');
        frame.warnings.push(
          'Direction and encryption state are unknown without connection tracking. The inspector decodes upper layers where captured context permits.',
        );
      } else {
        const pdu = bytes[4] & 15,
          length = bytes[5];
        const names = [
          'ADV_IND',
          'ADV_DIRECT_IND',
          'ADV_NONCONN_IND',
          'SCAN_REQ',
          'SCAN_RSP',
          'CONNECT_IND',
          'ADV_SCAN_IND',
        ];
        if (pdu === 7 || pdu === 8 || pdu === 9) {
          if (!length || bytes.length !== length + 9)
            throw new Error('Invalid extended advertising PDU length');
          frame.type = periodic
            ? meta.bleAuxType === 'aux-sync'
              ? 'AUX_SYNC_IND'
              : meta.bleAuxType === 'aux-chain'
                ? 'AUX_CHAIN_IND'
                : 'Periodic advertising'
            : pdu === 9
              ? 'ADV_DECISION_IND'
              : pdu === 8
                ? 'AUX_CONNECT_RSP'
                : frame.channel !== null && frame.channel >= 37
                  ? 'ADV_EXT_IND'
                  : frame.channel !== null
                    ? 'Auxiliary advertising'
                    : 'Extended advertising';
          let headerLength = bytes[6] & 63;
          if (pdu === 9) {
            need(7, 1, bytes.length - 3);
            const flags = bytes[7];
            headerLength = 1 + (flags & 1 ? 6 : 0) + (flags & 8 ? 2 : 0) + 3 + (flags & 64 ? 1 : 0);
            const decisionLength = length - 1 - headerLength;
            if (
              length < 5 ||
              length > 22 ||
              bytes[6] & 0x3e ||
              bytes[6] >> 6 === 3 ||
              flags & ~0x59 ||
              !(flags & 16) ||
              decisionLength < 0 ||
              decisionLength > 8 ||
              (bytes[6] & 1 && decisionLength < 6)
            )
              throw new Error('Invalid decision advertising payload');
          }
          const end = 7 + headerLength;
          need(7, headerLength, bytes.length - 3);
          field('fc', 'PDU header', frame.type, 4, 2);
          if (pdu === 9) field('decision-flags', 'Decision type flags', hex(bytes[6] & 63), 6, 1);
          else field('ext-header', 'Extended header length', String(headerLength), 6, 1);
          field(
            'adv-mode',
            'Advertising mode',
            ['Non-connectable, non-scannable', 'Connectable', 'Scannable', 'Reserved'][
              bytes[6] >> 6
            ],
            6,
            1,
          );
          frame.destination = 'Broadcast';
          if (headerLength) {
            const flags = bytes[7];
            let at = 8;
            for (const [bit, size, name] of [
              [0, 6, 'Advertiser address'],
              [1, 6, 'Target address'],
              [2, 1, 'CTEInfo'],
              [3, 2, 'Advertising data info'],
              [4, 3, 'Auxiliary pointer'],
              [5, 18, 'Sync info'],
              [6, 1, 'TX power'],
            ] as const) {
              if (!(flags & (1 << bit))) continue;
              need(at, size, end);
              const value =
                bit < 2
                  ? bytes
                      .slice(at, at + size)
                      .reverse()
                      .map((n) => hex(n))
                      .join(':')
                  : raw(bytes.slice(at, at + size));
              if (bit === 0) frame.source = value;
              if (bit === 1) frame.destination = value;
              field(`ext-${bit}`, name, value, at, size);
              at += size;
            }
            if (flags & 128) frame.warnings.push('Reserved extended-header flag is set.');
            if (at < end)
              field(
                'acad',
                'Additional controller advertising data',
                raw(bytes.slice(at, end)),
                at,
                end - at,
                'payload',
              );
          }
          if (end < bytes.length - 3) {
            const f = field(
              'extended-data',
              pdu === 9
                ? 'Decision data (raw; tag not resolved)'
                : periodic
                  ? 'Periodic advertising data (raw)'
                  : 'Advertising data',
              raw(bytes.slice(end, -3)),
              end,
              bytes.length - 3 - end,
              'application',
            );
            preview(f, end, bytes.length - 3);
          }
        } else {
          if (pdu > 6) throw new Error('Reserved advertising PDU type');
          if (length > 37 || length < 6 || bytes.length !== length + 9)
            throw new Error('Invalid legacy advertising PDU length');
          if (((pdu === 1 || pdu === 3) && length !== 12) || (pdu === 5 && length !== 34))
            throw new Error('Invalid address-bearing PDU length');
          frame.type = names[pdu];
          field(
            'fc',
            'PDU header',
            `${names[pdu]} · ${bytes[4] & 64 ? 'random' : 'public'} address`,
            4,
            1,
          );
          field('length', 'Payload length', `${length} bytes`, 5, 1);
          frame.source = bytes
            .slice(6, 12)
            .reverse()
            .map((n) => hex(n))
            .join(':');
          field(
            'source',
            pdu === 3 ? 'Scanner address' : pdu === 5 ? 'Initiator address' : 'Advertiser address',
            frame.source,
            6,
            6,
          );
          frame.destination = 'Broadcast';
          if ([1, 3, 5].includes(pdu)) {
            frame.destination = bytes
              .slice(12, 18)
              .reverse()
              .map((n) => hex(n))
              .join(':');
            field(
              'destination',
              pdu === 1 ? 'Target address' : 'Advertiser address',
              frame.destination,
              12,
              6,
            );
            if (pdu === 5) {
              // Core Vol 6 Part B 2.3.3.1: LLData, following InitA and AdvA.
              field('conn-aa', 'Connection access address', addr(18, 4), 18, 4);
              field('conn-crc-init', 'Connection CRC init', addr(22, 3), 22, 3);
              field('conn-window-size', 'Transmit window size', `${bytes[25] * 1.25} ms`, 25, 1);
              field('conn-window-offset', 'Transmit window offset', `${u16(26) * 1.25} ms`, 26, 2);
              field('conn-interval', 'Connection interval', `${u16(28) * 1.25} ms`, 28, 2);
              field('conn-latency', 'Peripheral latency', `${u16(30)} events`, 30, 2);
              field('conn-timeout', 'Supervision timeout', `${u16(32) * 10} ms`, 32, 2);
              const channels = Array.from({ length: 37 }, (_, i) => i).filter(
                (i) => bytes[34 + (i >> 3)] & (1 << (i & 7)),
              );
              field(
                'conn-map',
                'Data channel map',
                channels.join(', ') || 'No channels enabled',
                34,
                5,
              );
              field('conn-hop', 'Hop increment', String(bytes[39] & 31), 39, 1);
              const accuracy = [
                '251–500',
                '151–250',
                '101–150',
                '76–100',
                '51–75',
                '31–50',
                '21–30',
                '0–20',
              ];
              field('conn-sca', 'Sleep clock accuracy', `${accuracy[bytes[39] >> 5]} ppm`, 39, 1);
              field(
                'conn-csa',
                'Channel selection #2 indicated',
                bytes[4] & 32 ? 'Yes' : 'No',
                4,
                1,
              );
              if (
                channels.length < 2 ||
                bytes[38] & 0xe0 ||
                (bytes[39] & 31) < 5 ||
                (bytes[39] & 31) > 16
              )
                frame.warnings.push('Invalid connection channel map or hop increment.');
            }
          } else {
            let offset = 12;
            while (offset < 6 + length) {
              const n = bytes[offset];
              if (!n) break;
              need(offset + 1, n, 6 + length);
              const type = bytes[offset + 1],
                data = bytes.slice(offset + 2, offset + n + 1);
              const names: Record<number, string> = {
                1: 'Flags',
                8: 'Shortened local name',
                9: 'Local name',
                10: 'TX power',
                0x16: 'Service data (16-bit UUID)',
                0x20: 'Service data (32-bit UUID)',
                0x21: 'Service data (128-bit UUID)',
                0xff: 'Manufacturer data',
                0x31: 'Encrypted advertising data',
              };
              const f = field(
                `ad-${offset}`,
                names[type] ?? `AD type 0x${hex(type)}`,
                raw(data),
                offset,
                n + 1,
                'application',
              );
              if (type === 8 || type === 9) {
                const text = utf8Text(data);
                if (text !== null) {
                  f.value = text || '""';
                  f.text = [
                    { value: text, offset: offset + 2, length: data.length, inferred: false },
                  ];
                } else {
                  f.value += ' · Invalid UTF-8';
                  frame.warnings.push(
                    'Local name contains invalid UTF-8; original bytes retained.',
                  );
                }
              } else if (type === 10 && data.length === 1) {
                f.value = `${data[0] > 127 ? data[0] - 256 : data[0]} dBm`;
              } else if (type === 0xff || [0x16, 0x20, 0x21].includes(type)) {
                const prefix = type === 0x20 ? 4 : type === 0x21 ? 16 : 2;
                if (data.length >= prefix) {
                  f.value = `${type === 0xff ? 'Company ID' : 'Service UUID'} 0x${raw(data.slice(0, prefix).reverse()).replaceAll(' ', '')} · ${raw(data.slice(prefix))}`;
                  preview(f, offset + 2 + prefix, offset + n + 1);
                }
              } else if (
                ![
                  1, 2, 3, 4, 5, 6, 7, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12, 0x14, 0x15, 0x17, 0x18,
                  0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x22, 0x23, 0x27, 0x28, 0x29, 0x2a,
                  0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34,
                ].includes(type)
              ) {
                preview(f, offset + 2, offset + n + 1);
              }
              offset += n + 1;
            }
          }
        }
      }
    } else {
      dissectWpan(frame);
    }
    if (!frame.summary) frame.summary = frame.type;
  } catch (error) {
    frame.warnings.push((error as Error).message);
    frame.type = 'Malformed / unsupported';
    frame.summary = (error as Error).message;
  }
  if (frame.checksum) {
    const size = protocol === 'ble' ? 3 : fcs32(frame) ? 4 : 2;
    field(
      protocol === 'ble' ? 'crc' : 'fcs',
      protocol === 'ble' ? 'CRC' : 'Frame check sequence',
      `${integrityLabel(frame)} · received ${frame.checksum.received} · calculated ${frame.checksum.calculated}`,
      bytes.length - size,
      size,
      'check',
    );
  }
  const name = frame.fields.find(
    (f) => f.name === 'Local name' || f.name === 'Shortened local name',
  );
  if (name?.text?.length) frame.summary += ` · ${name.value}`;
  return frame;
}
