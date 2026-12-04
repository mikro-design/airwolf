// Discovery's device inventory: one entry per transmitter heard in a valid
// (checksum-verified) frame, merged across tunings and passes, the way nmap
// lists hosts. Only transmitters become devices: an address seen only as a
// destination is not evidence that anything is there. Every detail says where
// it came from: decoded from a frame, looked up in a table, or inferred.
import { networkName, sib1Network } from './plmn';
import type { NativePacket } from './types';

export type DetailSource = 'decoded' | 'lookup' | 'inferred';
export interface DeviceDetail {
  value: string;
  source: DetailSource;
}
export type LevelKind = 'frame dBFS' | 'channel dBFS' | 'RSRP dBFS' | 'C/N0 dB-Hz';
export interface Device {
  /** Stable identity, e.g. "wifi-ap:aa:bb:cc:dd:ee:ff", "ble:…", "15p4:1a62/0000". */
  key: string;
  protocol: NativePacket['protocol'];
  /** The identity as shown: MAC, BLE address, PAN/short address, DevAddr, cell. */
  address: string;
  role: string;
  name?: string;
  vendor?: { name: string; source: 'oui' | 'ble-company' };
  details: Record<string, DeviceDetail>;
  channels: number[];
  frequenciesMHz: number[];
  /** Best and latest level. "frame dBFS" is the mean power over the device's
   * own frames (the whole sampled band during them); "channel dBFS" the tuned
   * channel's peak while the frame was heard, not this device alone. */
  level?: { best: number; last: number; kind: LevelKind };
  firstSeen: number;
  lastSeen: number;
  frames: number;
  /** Keys of related devices: a Wi-Fi client's access point. */
  links?: string[];
  /** Vendor table keys, company first (see vendorKeys). */
  vendorKeys?: string[];
}

/** What one valid frame says about one transmitter. */
export interface Observation {
  key: string;
  address: string;
  role: string;
  name?: string;
  /** Hex OUI source (MAC or EUI-64, MSB first) or a BLE company ID. */
  oui?: string;
  company?: number;
  details?: Record<string, DeviceDetail>;
  channel?: number;
  links?: string[];
  level?: { value: number; kind: LevelKind };
}

/** Keys for the decoder worker's vendor tables: "m:" + MAC hex, "b:" + company hex. */
export function vendorKeys(o: Pick<Observation, 'oui' | 'company'>) {
  const keys: string[] = [];
  if (o.company !== undefined) keys.push(`b:${o.company.toString(16).padStart(4, '0')}`);
  if (o.oui) {
    const octets = o.oui.split(':').slice(0, 6);
    // An EUI-64 shares the registry prefix with a MAC; pad to six octets.
    while (octets.length < 6) octets.push('00');
    keys.push(`m:${octets.join('')}`);
  }
  return keys;
}

const hex2 = (x: number) => x.toString(16).padStart(2, '0');
const mac = (bytes: readonly number[]) => Array.from(bytes, hex2).join(':');
const decoded = (value: string): DeviceDetail => ({ value, source: 'decoded' });
const inferred = (value: string): DeviceDetail => ({ value, source: 'inferred' });
function text(bytes: readonly number[]) {
  // Shown as text only when it is printable UTF-8; anything else stays unnamed.
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
    return /^[^\u0000-\u001f\u007f]+$/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
/** Unicast, globally administered or not: group addresses are never devices. */
const unicast = (b: readonly number[]) => (b[0] & 1) === 0;
/** A locally administered MAC: most phones randomize theirs per network. */
const randomized = (b: readonly number[]) => (b[0] & 2) !== 0;

// ---- Wi-Fi (IEEE 802.11; bytes end with the 4-byte FCS) -------------------

interface WifiElements {
  ssid?: string;
  hiddenSsid?: boolean;
  channel?: number;
  security?: string;
  standard?: string;
}
const AKM: Record<number, string> = {
  1: '802.1X',
  2: 'PSK',
  3: 'FT-802.1X',
  4: 'FT-PSK',
  5: '802.1X-SHA256',
  6: 'PSK-SHA256',
  8: 'SAE',
  9: 'FT-SAE',
  11: '802.1X Suite-B',
  12: '802.1X Suite-B-192',
  18: 'OWE',
  24: 'SAE-EXT',
  25: 'FT-SAE-EXT',
};
/** The usual name for an RSN AKM set: WPA2/WPA3 Personal or Enterprise, OWE. */
export function rsnSecurity(akms: number[]) {
  const set = new Set(akms);
  const sae = [8, 9, 24, 25].some((a) => set.has(a));
  const psk = [2, 4, 6].some((a) => set.has(a));
  const eap = [1, 3, 5].some((a) => set.has(a));
  if (set.has(12)) return 'WPA3-Enterprise 192-bit';
  if (set.has(18)) return 'OWE (Enhanced Open)';
  if (sae && psk) return 'WPA2/WPA3-Personal';
  if (sae) return 'WPA3-Personal';
  if (psk) return 'WPA2-Personal';
  if (eap) return 'WPA2/WPA3-Enterprise (802.1X)';
  return akms.length ? `RSN (${akms.map((a) => AKM[a] ?? `AKM ${a}`).join(', ')})` : 'RSN';
}
function wifiElements(b: readonly number[], from: number, end: number, privacy: boolean) {
  const out: WifiElements = {};
  let rsn: string | undefined,
    wpa = false,
    ht = false,
    vht = false,
    he = false,
    eht = false;
  for (let at = from; at + 2 <= end;) {
    const id = b[at],
      length = b[at + 1],
      body = at + 2;
    if (body + length > end) break;
    if (id === 0) {
      const ssid = b.slice(body, body + length);
      if (length === 0 || ssid.every((x) => x === 0)) out.hiddenSsid = true;
      else out.ssid = text(ssid);
    } else if (id === 3 && length === 1) out.channel = b[body];
    else if (id === 48 && length >= 2) {
      // Version, group cipher, pairwise ciphers, then the AKM suites.
      let at2 = body + 2 + 4;
      const pairwise = at2 + 2 <= body + length ? b[at2] | (b[at2 + 1] << 8) : 0;
      at2 += 2 + 4 * pairwise;
      const count = at2 + 2 <= body + length ? b[at2] | (b[at2 + 1] << 8) : 0;
      const akms: number[] = [];
      for (let i = 0; i < count && at2 + 2 + 4 * i + 4 <= body + length; i++) {
        const s = at2 + 2 + 4 * i;
        if (b[s] === 0x00 && b[s + 1] === 0x0f && b[s + 2] === 0xac) akms.push(b[s + 3]);
      }
      rsn = rsnSecurity(akms);
    } else if (
      id === 221 &&
      length >= 4 &&
      b[body] === 0x00 &&
      b[body + 1] === 0x50 &&
      b[body + 2] === 0xf2 &&
      b[body + 3] === 0x01
    )
      wpa = true;
    else if (id === 45) ht = true;
    else if (id === 191) vht = true;
    else if (id === 255 && length >= 1) {
      if (b[body] === 35) he = true;
      if (b[body] === 108) eht = true;
    }
    at = body + length;
  }
  out.security = rsn ?? (wpa ? 'WPA' : privacy ? 'WEP' : 'Open');
  out.standard = eht
    ? 'Wi-Fi 7 (802.11be)'
    : he
      ? 'Wi-Fi 6 (802.11ax)'
      : vht
        ? 'Wi-Fi 5 (802.11ac)'
        : ht
          ? 'Wi-Fi 4 (802.11n)'
          : undefined;
  return out;
}

function wifiObservations(b: readonly number[]): Observation[] {
  if (b.length < 24 + 4) return [];
  const end = b.length - 4;
  const type = (b[0] >> 2) & 3,
    subtype = b[0] >> 4;
  const toDs = (b[1] & 1) !== 0,
    fromDs = (b[1] & 2) !== 0;
  const a1 = b.slice(4, 10),
    a2 = b.slice(10, 16),
    a3 = b.slice(16, 22);
  const ap = (bssid: readonly number[], extra: Partial<Observation> = {}): Observation => ({
    key: `wifi-ap:${mac(bssid)}`,
    address: mac(bssid),
    role: 'access point',
    oui: mac(bssid),
    ...extra,
  });
  const client = (
    station: readonly number[],
    bssid: readonly number[] | undefined,
    details: Record<string, DeviceDetail> = {},
  ): Observation | undefined => {
    if (!unicast(station)) return;
    return {
      key: `wifi-sta:${mac(station)}`,
      address: mac(station),
      role: 'client',
      oui: randomized(station) ? undefined : mac(station),
      details: {
        ...(randomized(station) ? { MAC: inferred('randomized (locally administered)') } : {}),
        ...details,
      },
      links: bssid && unicast(bssid) ? [`wifi-ap:${mac(bssid)}`] : undefined,
    };
  };
  if (type === 0) {
    // Management. Beacon (8) and probe response (5) come from the access
    // point: BSSID, capability (privacy bit) and information elements.
    if (subtype === 8 || subtype === 5) {
      if (end < 36 || !unicast(a3)) return [];
      const e = wifiElements(b, 36, end, (b[34] & 0x10) !== 0);
      const details: Record<string, DeviceDetail> = { Security: decoded(e.security!) };
      if (e.standard) details.Standard = decoded(e.standard);
      if (e.hiddenSsid) details.SSID = decoded('hidden');
      return [ap(a3, { name: e.ssid, channel: e.channel, details })];
    }
    // Probe request: a client looking for networks (often randomized).
    if (subtype === 4) {
      const e = end > 24 ? wifiElements(b, 24, end, false) : {};
      const seen = client(a2, undefined, e.ssid ? { 'Probing for': decoded(e.ssid) } : {});
      return seen ? [seen] : [];
    }
    // Other management frames: from the AP when the transmitter is the BSSID.
    if (mac(a2) === mac(a3)) return unicast(a3) ? [ap(a3)] : [];
    const seen = client(a2, a3);
    return seen ? [seen] : [];
  }
  if (type === 2) {
    // Data: to the AP (ToDS) the client is the transmitter; from the AP
    // (FromDS) the AP is. Ad hoc: transmitter and BSSID. WDS (both) skipped.
    if (toDs && !fromDs) {
      const seen = client(a2, a1);
      return seen ? [seen] : [];
    }
    if (fromDs && !toDs) return unicast(a2) ? [ap(a2)] : [];
    if (!toDs && !fromDs) {
      const seen = client(a2, a3, { Mode: decoded('ad hoc / direct') });
      return seen ? [seen] : [];
    }
  }
  return [];
}

// ---- BLE (access address, 2-byte header, PDU, 3-byte CRC) ------------------

const BLE_ADV_AA = [0xd6, 0xbe, 0x89, 0x8e];
const PDU_NAMES: Record<number, string> = {
  0: 'ADV_IND',
  1: 'ADV_DIRECT_IND',
  2: 'ADV_NONCONN_IND',
  3: 'SCAN_REQ',
  4: 'SCAN_RSP',
  5: 'CONNECT_IND',
  6: 'ADV_SCAN_IND',
  7: 'ADV_EXT_IND',
};
/** Random address kinds by the two most significant bits (Core Vol 6 B 1.3). */
function bleAddressType(address: readonly number[], random: boolean) {
  if (!random) return 'public';
  const top = address[5] >> 6;
  return top === 3
    ? 'random static'
    : top === 1
      ? 'random resolvable (rotates)'
      : top === 0
        ? 'random non-resolvable'
        : 'random (reserved type)';
}
const bleAddress = (bytes: readonly number[]) => mac([...bytes].reverse());
const uuid16 = (lo: number, hi: number) =>
  `0x${hex2(hi)}${hex2(lo)}`.toUpperCase().replace('0X', '0x');
function uuid128(bytes: readonly number[]) {
  const h = [...bytes].reverse().map(hex2).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function bleAdvertising(b: readonly number[], from: number, end: number) {
  const out: {
    name?: string;
    shortName?: string;
    company?: number;
    services: string[];
    txPower?: number;
    appearance?: number;
  } = { services: [] };
  for (let at = from; at + 1 < end;) {
    const length = b[at];
    if (!length || at + 1 + length > end) break;
    const type = b[at + 1],
      d = at + 2,
      n = length - 1;
    if (type === 0x09 && n > 0) out.name = text(b.slice(d, d + n)) ?? out.name;
    else if (type === 0x08 && n > 0) out.shortName = text(b.slice(d, d + n));
    else if ((type === 0x02 || type === 0x03) && n >= 2)
      for (let i = 0; i + 1 < n; i += 2) out.services.push(uuid16(b[d + i], b[d + i + 1]));
    else if ((type === 0x06 || type === 0x07) && n >= 16)
      for (let i = 0; i + 15 < n; i += 16) out.services.push(uuid128(b.slice(d + i, d + i + 16)));
    else if (type === 0x16 && n >= 2) out.services.push(uuid16(b[d], b[d + 1]));
    else if (type === 0x0a && n === 1) out.txPower = (b[d] << 24) >> 24;
    else if (type === 0x19 && n === 2) out.appearance = b[d] | (b[d + 1] << 8);
    else if (type === 0xff && n >= 2) out.company = b[d] | (b[d + 1] << 8);
    at += 1 + length;
  }
  return out;
}

function bleObservations(b: readonly number[]): Observation[] {
  if (b.length < 4 + 2 + 6 + 3 || BLE_ADV_AA.some((x, i) => b[i] !== x)) return [];
  const type = b[4] & 0x0f,
    txRandom = (b[4] & 0x40) !== 0,
    rxRandom = (b[4] & 0x80) !== 0;
  const end = Math.min(b.length - 3, 6 + b[5]);
  const device = (
    address: readonly number[],
    random: boolean,
    role: string,
    extra: Partial<Observation> = {},
  ): Observation => ({
    key: `ble:${bleAddress(address)}`,
    address: bleAddress(address),
    role,
    oui: random ? undefined : bleAddress(address),
    ...extra,
    details: {
      'Address type': decoded(bleAddressType(address, random)),
      ...extra.details,
    },
  });
  const advertiser = (address: readonly number[], adFrom: number, connectable: boolean) => {
    const ad = bleAdvertising(b, adFrom, end);
    const details: Record<string, DeviceDetail> = {
      Advertising: decoded(`${PDU_NAMES[type]}${connectable ? ' (connectable)' : ''}`),
    };
    if (ad.services.length) details.Services = decoded(ad.services.join(', '));
    if (ad.txPower !== undefined) details['TX power'] = decoded(`${ad.txPower} dBm`);
    if (ad.appearance !== undefined)
      details.Appearance = decoded(`0x${ad.appearance.toString(16).padStart(4, '0')}`);
    if (ad.company !== undefined)
      details['Company ID'] = decoded(`0x${ad.company.toString(16).padStart(4, '0')}`);
    return device(address, txRandom, 'advertiser', {
      name: ad.name ?? ad.shortName,
      company: ad.company,
      details,
    });
  };
  if (type === 0 || type === 6) return [advertiser(b.slice(6, 12), 12, type === 0)];
  if (type === 2) return [advertiser(b.slice(6, 12), 12, false)];
  if (type === 4) {
    // A scan response adds names and services, not how the device advertises.
    const response = advertiser(b.slice(6, 12), 12, false);
    delete response.details!.Advertising;
    return [response];
  }
  if (type === 1)
    return [
      device(b.slice(6, 12), txRandom, 'advertiser', {
        details: { Advertising: decoded('ADV_DIRECT_IND (connectable, directed)') },
      }),
    ];
  // SCAN_REQ and CONNECT_IND: the scanner or initiator transmits; it is a
  // central (phone, hub) looking at the advertiser named after it.
  if (type === 3 || type === 5) {
    if (end < 18) return [];
    const advertiser = `ble:${bleAddress(b.slice(12, 18))}`;
    return [
      device(b.slice(6, 12), txRandom, type === 3 ? 'scanner' : 'central (connecting)', {
        links: [advertiser],
        details: {
          [type === 3 ? 'Scanned' : 'Connected to']: decoded(
            `${bleAddress(b.slice(12, 18))} (${rxRandom ? 'random' : 'public'})`,
          ),
        },
      }),
    ];
  }
  // Extended advertising (ADV_EXT_IND, AUX_*): the common extended header
  // names the advertiser when its AdvA flag is set.
  if (type === 7 && end > 7) {
    const headerLength = b[6] & 0x3f,
      mode = b[6] >> 6;
    if (!headerLength || 7 + headerLength > end) return [];
    const flags = b[7];
    if (!(flags & 1) || 8 + 6 > end) return [];
    const ad = bleAdvertising(b, 7 + headerLength, end);
    const obs = advertiser(b.slice(8, 14), 7 + headerLength, (mode & 1) !== 0);
    obs.details!.Advertising = decoded(`extended${mode & 1 ? ' (connectable)' : ''}`);
    if (!ad.name && !ad.services.length && ad.company === undefined) delete obs.name;
    return [obs];
  }
  return [];
}

// ---- IEEE 802.15.4 / Zigbee (MAC frame, 2-byte FCS) ------------------------

const eui64 = (bytes: readonly number[]) => mac([...bytes].reverse());
function wpanObservations(b: readonly number[], protocol: string): Observation[] {
  if (b.length < 3 + 2) return [];
  const fcf = b[0] | (b[1] << 8);
  const frameType = fcf & 7,
    security = (fcf & 0x08) !== 0,
    compress = (fcf & 0x40) !== 0,
    dstMode = (fcf >> 10) & 3,
    version = (fcf >> 12) & 3,
    srcMode = (fcf >> 14) & 3;
  if (frameType === 2 || srcMode === 0 || srcMode === 1 || version === 3) return [];
  let at = 3;
  const end = b.length - 2;
  let dstPan: number | undefined;
  if (dstMode) {
    dstPan = b[at] | (b[at + 1] << 8);
    at += 2 + (dstMode === 2 ? 2 : 8);
  }
  let srcPan = dstPan;
  if (!compress || dstMode === 0) {
    srcPan = b[at] | (b[at + 1] << 8);
    at += 2;
  }
  const srcLength = srcMode === 2 ? 2 : 8;
  if (at + srcLength > end || srcPan === undefined) return [];
  const src = b.slice(at, at + srcLength);
  at += srcLength;
  const pan = srcPan.toString(16).padStart(4, '0');
  const details: Record<string, DeviceDetail> = {
    PAN: decoded(`0x${pan}`),
    'MAC security': decoded(security ? 'on' : 'off'),
  };
  let role = 'device';
  let ext: readonly number[] | undefined;
  if (frameType === 0 && at + 2 <= end) {
    // Beacon: superframe specification; bit 14 marks the PAN coordinator.
    const superframe = b[at] | (b[at + 1] << 8);
    role = superframe & 0x4000 ? 'coordinator' : 'router (beacons)';
    details['Joining'] = decoded(superframe & 0x8000 ? 'permitted' : 'closed');
  }
  if (frameType === 1 && !security && protocol === 'zigbee' && at + 8 <= end) {
    // Zigbee NWK header: when the NWK source is this MAC source, an extended
    // source address (flag bit 12) gives the device's IEEE address.
    const nwk = b[at] | (b[at + 1] << 8);
    const nwkVersion = (nwk >> 2) & 0xf;
    const nwkSrc = b[at + 4] | (b[at + 5] << 8);
    if (nwkVersion === 2 && srcMode === 2 && nwkSrc === (src[0] | (src[1] << 8))) {
      details['NWK security'] = decoded(nwk & 0x0200 ? 'on' : 'off');
      let x = at + 8;
      if (nwk & 0x0800) x += 8;
      if (nwk & 0x1000 && x + 8 <= end) ext = b.slice(x, x + 8);
    }
  }
  if (srcMode === 2) {
    const short = (src[0] | (src[1] << 8)).toString(16).padStart(4, '0');
    if (protocol === 'zigbee' && short === '0000' && role === 'device') role = 'coordinator';
    if (ext) details['IEEE address'] = decoded(eui64(ext));
    return [
      {
        key: `15p4:${pan}/${short}`,
        address: `PAN ${pan} · 0x${short}`,
        role,
        oui: ext ? eui64(ext) : undefined,
        details,
      },
    ];
  }
  return [
    {
      key: `15p4:${eui64(src)}`,
      address: eui64(src),
      role,
      oui: eui64(src),
      details,
    },
  ];
}

// ---- LoRaWAN (LoRa payload; LoRaWAN layout inferred) -----------------------

const NWKID_BITS = [6, 6, 9, 11, 12, 13, 15, 17];
/** NetID type and NwkID from a DevAddr (LoRaWAN Backend Interfaces 6.1). */
export function devAddrNetwork(devAddr: number) {
  let type = 0;
  while (type < 8 && devAddr & (0x80000000 >>> type)) type++;
  if (type > 7) return undefined;
  const bits = NWKID_BITS[type];
  const nwkId = (devAddr >>> (32 - (type + 1) - bits)) & ((1 << bits) - 1);
  return { type, nwkId };
}
function loraObservations(b: readonly number[]): Observation[] {
  const mhdr = b[0],
    mtype = mhdr >> 5;
  if (mhdr & 0x1f) return [];
  const layout = inferred('LoRaWAN (layout matches; the payload could be private LoRa)');
  if (mtype === 0 && b.length === 23) {
    // Join request: JoinEUI and DevEUI, little-endian.
    const devEui = eui64(b.slice(9, 17));
    return [
      {
        key: `lorawan:${devEui}`,
        address: `DevEUI ${devEui}`,
        role: 'end device (joining)',
        oui: devEui,
        details: { JoinEUI: decoded(eui64(b.slice(1, 9))), Frame: layout },
      },
    ];
  }
  if ((mtype === 2 || mtype === 4) && b.length >= 12) {
    const devAddr = (b[1] | (b[2] << 8) | (b[3] << 16) | (b[4] << 24)) >>> 0;
    const text = devAddr.toString(16).padStart(8, '0').toUpperCase();
    const net = devAddrNetwork(devAddr);
    const details: Record<string, DeviceDetail> = {
      Uplink: decoded(mtype === 4 ? 'confirmed' : 'unconfirmed'),
      Frame: layout,
    };
    if (net)
      details.Network = decoded(
        `NetID type ${net.type}, NwkID 0x${net.nwkId.toString(16).toUpperCase()}`,
      );
    return [{ key: `lorawan:${text}`, address: `DevAddr ${text}`, role: 'end device', details }];
  }
  return [];
}

/** The transmitters one valid frame identifies. Empty for frames that name none. */
export function observations(packet: NativePacket): Observation[] {
  const b = packet.bytes;
  switch (packet.protocol) {
    case 'wifi':
      return wifiObservations(b);
    case 'ble':
      return bleObservations(b);
    case 'zigbee':
    case '15p4':
      return wpanObservations(b, packet.protocol);
    case 'lora':
      return loraObservations(b);
    case 'lte': {
      if (packet.ltePci === undefined) return [];
      const mhz = Math.round(packet.frequencyHz / 1e5) / 10;
      const details: Record<string, DeviceDetail> = { PCI: decoded(String(packet.ltePci)) };
      let name: string | undefined;
      if (packet.lteChannel === 'bcch-dl-sch') {
        const network = sib1Network(b);
        if (network) {
          name = networkName(network.plmns[0]);
          details.Networks = decoded(network.plmns.join(', '));
          details.TAC = decoded(String(network.tac));
          details['Cell ID'] = decoded(String(network.cellId));
        }
      }
      if (packet.lteSnrDb !== undefined) details.SNR = decoded(`${packet.lteSnrDb.toFixed(1)} dB`);
      return [
        {
          key: `lte:${mhz}/${packet.ltePci}`,
          address: `${mhz} MHz · PCI ${packet.ltePci}`,
          role: 'cell',
          name,
          details,
          level:
            packet.lteRsrpDb !== undefined
              ? { value: packet.lteRsrpDb, kind: 'RSRP dBFS' }
              : undefined,
        },
      ];
    }
    case 'nr': {
      if (packet.nrPci === undefined) return [];
      const ssb = Math.round((packet.nrSsbFrequencyHz ?? packet.frequencyHz) / 1e4) / 100;
      const details: Record<string, DeviceDetail> = { PCI: decoded(String(packet.nrPci)) };
      if (packet.nrSnrDb !== undefined) details.SNR = decoded(`${packet.nrSnrDb.toFixed(1)} dB`);
      return [
        {
          key: `nr:${ssb}/${packet.nrPci}`,
          address: `SSB ${ssb} MHz · PCI ${packet.nrPci}`,
          role: 'cell',
          details,
          level:
            packet.nrRsrpDb !== undefined
              ? { value: packet.nrRsrpDb, kind: 'RSRP dBFS' }
              : undefined,
        },
      ];
    }
    case 'gps':
      if (packet.gpsPrn === undefined) return [];
      return [
        {
          key: `gps:${packet.gpsPrn}`,
          address: `PRN ${packet.gpsPrn}`,
          role: 'satellite',
          level:
            packet.gpsCn0 !== undefined ? { value: packet.gpsCn0, kind: 'C/N0 dB-Hz' } : undefined,
        },
      ];
    case 'esb': {
      const width = packet.esbAddressWidth;
      if (!width || b.length < width) return [];
      const address = Array.from(b.slice(0, width), hex2).join('').toUpperCase();
      return [{ key: `esb:${address}`, address, role: 'device', details: {} }];
    }
    default:
      return [];
  }
}

const sorted = (list: number[], value: number) =>
  list.includes(value) ? list : [...list, value].sort((a, b) => a - b);

/** Devices by key, merged across tunings and passes. */
export class Inventory {
  private devices = new Map<string, Device>();
  private names: Record<string, string> = {};
  private asked = new Set<string>();
  /** Vendor keys not yet asked of the vendor tables. */
  pendingVendorKeys() {
    const keys = new Set<string>();
    for (const d of this.devices.values())
      if (!d.vendor) for (const k of d.vendorKeys ?? []) if (!this.asked.has(k)) keys.add(k);
    return [...keys];
  }
  /** Names answered for keys (unknown keys are simply absent). */
  applyVendors(asked: string[], names: Record<string, string>) {
    for (const k of asked) this.asked.add(k);
    Object.assign(this.names, names);
    for (const d of this.devices.values()) this.resolve(d);
  }
  private resolve(d: Device) {
    if (d.vendor) return;
    for (const k of d.vendorKeys ?? []) {
      const name = this.names[k];
      if (name) {
        d.vendor = { name, source: k.startsWith('b:') ? 'ble-company' : 'oui' };
        return;
      }
    }
  }
  /** Add one valid packet. channelLevel: the tuned channel's peak (dBFS) now. */
  add(packet: NativePacket, channelLevel?: number | null) {
    const seen = observations(packet);
    for (const o of seen) {
      // The transmitter's own frame level where the receiver measured it,
      // else the tuned channel's peak.
      const level =
        o.level ??
        (packet.levelDb !== undefined && Number.isFinite(packet.levelDb)
          ? { value: packet.levelDb, kind: 'frame dBFS' as const }
          : undefined) ??
        (channelLevel !== undefined && channelLevel !== null
          ? { value: channelLevel, kind: 'channel dBFS' as const }
          : undefined);
      const device = this.devices.get(o.key) ?? {
        key: o.key,
        protocol: packet.protocol,
        address: o.address,
        role: o.role,
        details: {},
        channels: [],
        frequenciesMHz: [],
        firstSeen: packet.time,
        lastSeen: packet.time,
        frames: 0,
      };
      device.frames++;
      device.firstSeen = Math.min(device.firstSeen, packet.time);
      device.lastSeen = Math.max(device.lastSeen, packet.time);
      // A more specific role wins over the generic one (beacon > data frame).
      if (device.role === 'device' || device.role === 'client' || o.role === 'coordinator')
        device.role = o.role === 'device' ? device.role : o.role;
      if (o.name) device.name = o.name;
      Object.assign(device.details, o.details);
      const channel = o.channel ?? packet.channel;
      if (channel !== undefined && channel >= 0) device.channels = sorted(device.channels, channel);
      device.frequenciesMHz = sorted(
        device.frequenciesMHz,
        Math.round(packet.frequencyHz / 1e5) / 10,
      );
      if (o.links)
        device.links = [...new Set([...(device.links ?? []), ...o.links])].filter(
          (k) => k !== device.key,
        );
      if (level) {
        if (device.level && device.level.kind !== level.kind && level.kind === 'channel dBFS') {
          // Keep a device's own measurement over the channel peak.
        } else if (device.level?.kind === 'frame dBFS' && level.kind !== 'frame dBFS') {
          // Likewise a measured frame level over anything coarser.
        } else
          device.level = {
            best:
              device.level?.kind === level.kind
                ? Math.max(device.level.best, level.value)
                : level.value,
            last: level.value,
            kind: level.kind,
          };
      }
      const keys = vendorKeys(o);
      if (keys.length) device.vendorKeys = [...new Set([...(device.vendorKeys ?? []), ...keys])];
      this.resolve(device);
      this.devices.set(o.key, device);
    }
    return seen.length;
  }
  list(): Device[] {
    return [...this.devices.values()].map((d) => ({
      ...d,
      details: { ...d.details },
      channels: [...d.channels],
      frequenciesMHz: [...d.frequenciesMHz],
      ...(d.links ? { links: [...d.links] } : {}),
      ...(d.vendorKeys ? { vendorKeys: [...d.vendorKeys] } : {}),
      ...(d.vendor ? { vendor: { ...d.vendor } } : {}),
    }));
  }
  get size() {
    return this.devices.size;
  }
}
