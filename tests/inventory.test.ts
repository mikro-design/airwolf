import { describe, expect, test } from 'vitest';
import {
  Inventory,
  devAddrNetwork,
  observations,
  rsnSecurity,
  vendorKeys,
} from '../src/lib/inventory';
import { devicesCsv, deviceReport } from '../src/lib/activity-report';
import type { NativePacket } from '../src/lib/types';

const packet = (
  protocol: NativePacket['protocol'],
  bytes: number[],
  extra: Partial<NativePacket> = {},
): NativePacket => ({
  protocol,
  bytes,
  time: 1_000,
  channel: 0,
  frequencyHz: 2_437_000_000,
  sampleRateHz: 20e6,
  firstSample: 0,
  endSample: 1,
  ...extra,
});
const macBytes = (text: string) => text.split(':').map((x) => parseInt(x, 16));
const ie = (id: number, body: number[]) => [id, body.length, ...body];
const FCS = [0, 0, 0, 0];

// 802.11 beacon: FC 0x80, duration, DA broadcast, SA = BSSID, BSSID, seq,
// timestamp (8), interval (2), capability (2), elements.
function beacon(bssid: string, elements: number[], capability = 0x0001) {
  const b = macBytes(bssid);
  return [
    0x80,
    0x00,
    0,
    0,
    ...[0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
    ...b,
    ...b,
    0x10,
    0x00,
    ...Array(8).fill(0),
    0x64,
    0x00,
    capability & 0xff,
    capability >> 8,
    ...elements,
    ...FCS,
  ];
}
const rsn = (akms: number[]) =>
  ie(48, [
    1,
    0,
    0x00,
    0x0f,
    0xac,
    4,
    1,
    0,
    0x00,
    0x0f,
    0xac,
    4,
    akms.length,
    0,
    ...akms.flatMap((a) => [0x00, 0x0f, 0xac, a]),
    0,
    0,
  ]);
// Data frame header: FC (type 2), flags, duration, three addresses, seq.
function data(flags: number, a1: string, a2: string, a3: string) {
  return [
    0x08,
    flags,
    0,
    0,
    ...macBytes(a1),
    ...macBytes(a2),
    ...macBytes(a3),
    0,
    0,
    1,
    2,
    3,
    ...FCS,
  ];
}
const AA = [0xd6, 0xbe, 0x89, 0x8e];
// BLE advertising PDU: header (type, TxAdd/RxAdd), length, payload, CRC.
function adv(type: number, header: number, payload: number[]) {
  return [...AA, type | header, payload.length, ...payload, 0, 0, 0];
}
const ad = (type: number, body: number[]) => [body.length + 1, type, ...body];
const bleAddr = (text: string) => macBytes(text).reverse();

describe('Wi-Fi', () => {
  test('a beacon names its access point: SSID, channel, security and standard', () => {
    const [o] = observations(
      packet(
        'wifi',
        beacon(
          '24:a4:3c:01:02:03',
          [
            ...ie(0, [...Buffer.from('HomeNet')]),
            ...ie(3, [6]),
            ...rsn([2, 8]),
            ...ie(45, Array(26).fill(0)),
            ...ie(255, [35, ...Array(20).fill(0)]),
          ],
          0x0011,
        ),
      ),
    );
    expect(o).toMatchObject({
      key: 'wifi-ap:24:a4:3c:01:02:03',
      role: 'access point',
      name: 'HomeNet',
      channel: 6,
      details: {
        Security: { value: 'WPA2/WPA3-Personal', source: 'decoded' },
        Standard: { value: 'Wi-Fi 6 (802.11ax)', source: 'decoded' },
      },
    });
    expect(vendorKeys(o)).toEqual(['m:24a43c010203']);
  });
  test('security: WEP by the privacy bit alone, Open without it, hidden SSIDs said so', () => {
    const wep = observations(packet('wifi', beacon('00:11:22:33:44:55', ie(0, []), 0x0011)))[0];
    expect(wep.details?.Security.value).toBe('WEP');
    expect(wep.details?.SSID.value).toBe('hidden');
    expect(wep.name).toBeUndefined();
    const open = observations(
      packet('wifi', beacon('00:11:22:33:44:55', ie(0, [0x41]), 0x0001)),
    )[0];
    expect(open.details?.Security.value).toBe('Open');
  });
  test('RSN AKM suites map to the usual names', () => {
    expect(rsnSecurity([8])).toBe('WPA3-Personal');
    expect(rsnSecurity([2])).toBe('WPA2-Personal');
    expect(rsnSecurity([1])).toBe('WPA2/WPA3-Enterprise (802.1X)');
    expect(rsnSecurity([12])).toBe('WPA3-Enterprise 192-bit');
    expect(rsnSecurity([18])).toBe('OWE (Enhanced Open)');
  });
  test('clients are their own transmissions only; randomized MACs are marked, not looked up', () => {
    // To the AP: addr1 BSSID, addr2 the client (locally administered).
    const [client] = observations(
      packet('wifi', data(0x01, '24:a4:3c:01:02:03', 'da:a1:19:00:00:01', 'ff:ff:ff:ff:ff:ff')),
    );
    expect(client).toMatchObject({
      key: 'wifi-sta:da:a1:19:00:00:01',
      role: 'client',
      links: ['wifi-ap:24:a4:3c:01:02:03'],
      details: { MAC: { source: 'inferred' } },
    });
    expect(vendorKeys(client)).toEqual([]);
    // From the AP: the transmitter is the AP, never the destination.
    const fromAp = observations(
      packet('wifi', data(0x02, 'da:a1:19:00:00:01', '24:a4:3c:01:02:03', '24:a4:3c:01:02:03')),
    );
    expect(fromAp.map((o) => o.key)).toEqual(['wifi-ap:24:a4:3c:01:02:03']);
    // A group transmitter address is never a device.
    expect(
      observations(
        packet('wifi', data(0x01, '24:a4:3c:01:02:03', '01:00:5e:00:00:01', '24:a4:3c:01:02:03')),
      ),
    ).toEqual([]);
  });
  test('a probe request lists the client and the network it asks for', () => {
    const probe = [
      0x40,
      0,
      0,
      0,
      ...Array(6).fill(0xff),
      ...macBytes('3c:22:fb:00:00:02'),
      ...Array(6).fill(0xff),
      0,
      0,
      ...ie(0, [...Buffer.from('Office')]),
      ...FCS,
    ];
    const [o] = observations(packet('wifi', probe));
    expect(o).toMatchObject({
      key: 'wifi-sta:3c:22:fb:00:00:02',
      details: { 'Probing for': { value: 'Office' } },
    });
    expect(vendorKeys(o)).toEqual(['m:3c22fb000002']);
  });
});

describe('BLE', () => {
  test('an advertisement: address type, name, services, TX power and company', () => {
    const address = 'c4:12:34:56:78:9a'; // random static (top bits 11)
    const [o] = observations(
      packet(
        'ble',
        adv(0, 0x40, [
          ...bleAddr(address),
          ...ad(0x01, [0x06]),
          ...ad(0x09, [...Buffer.from('Tag')]),
          ...ad(0x03, [0x0f, 0x18]),
          ...ad(0x0a, [0xf4]),
          ...ad(0xff, [0x4c, 0x00, 1, 2]),
        ]),
        { channel: 37, frequencyHz: 2_402_000_000 },
      ),
    );
    expect(o).toMatchObject({
      key: `ble:${address}`,
      role: 'advertiser',
      name: 'Tag',
      company: 0x004c,
      details: {
        'Address type': { value: 'random static' },
        Advertising: { value: 'ADV_IND (connectable)' },
        Services: { value: '0x180F' },
        'TX power': { value: '-12 dBm' },
      },
    });
    // Random addresses carry no OUI: only the company ID is looked up.
    expect(vendorKeys(o)).toEqual(['b:004c']);
  });
  test('a scan response adds a name without replacing how the device advertises', () => {
    const inventory = new Inventory();
    const address = bleAddr('c4:12:34:56:78:9a');
    inventory.add(packet('ble', adv(0, 0x40, [...address, ...ad(0x01, [0x06])])));
    inventory.add(packet('ble', adv(4, 0x40, [...address, ...ad(0x09, [...Buffer.from('Tag')])])));
    const [d] = inventory.list();
    expect(d.name).toBe('Tag');
    expect(d.details.Advertising.value).toBe('ADV_IND (connectable)');
    expect(d.frames).toBe(2);
  });
  test('a scan request names the scanner, linked to the advertiser it asked', () => {
    const [o] = observations(
      packet(
        'ble',
        adv(3, 0x40, [...bleAddr('5a:00:00:00:00:01'), ...bleAddr('00:1b:dc:00:00:02')]),
      ),
    );
    expect(o).toMatchObject({
      key: 'ble:5a:00:00:00:00:01',
      role: 'scanner',
      links: ['ble:00:1b:dc:00:00:02'],
      details: { 'Address type': { value: 'random resolvable (rotates)' } },
    });
  });
  test('extended advertising names the advertiser from the common extended header', () => {
    const payload = [0x07 | (1 << 6), 0x01, ...bleAddr('00:1b:dc:00:00:03')];
    const [o] = observations(packet('ble', adv(7, 0x00, payload)));
    expect(o).toMatchObject({
      key: 'ble:00:1b:dc:00:00:03',
      details: {
        'Address type': { value: 'public' },
        Advertising: { value: 'extended (connectable)' },
      },
    });
    expect(vendorKeys(o)).toEqual(['m:001bdc000003']);
  });
  test('data-channel PDUs name nobody', () => {
    expect(
      observations(packet('ble', [0x12, 0x34, 0x56, 0x78, 0x01, 0x02, 1, 2, 0, 0, 0, 0, 0, 0, 0])),
    ).toEqual([]);
  });
});

describe('IEEE 802.15.4 / Zigbee', () => {
  test('a beacon from the PAN coordinator', () => {
    // FCF: beacon (0), src short (mode 2), version 0; seq; src PAN; src addr; superframe; FCS.
    const frame = [0x00, 0x80, 7, 0x62, 0x1a, 0x00, 0x00, 0xff, 0xcf, 0, 0, 0];
    const [o] = observations(packet('zigbee', frame, { channel: 15 }));
    expect(o).toMatchObject({
      key: '15p4:1a62/0000',
      role: 'coordinator',
      details: { PAN: { value: '0x1a62' }, Joining: { value: 'permitted' } },
    });
  });
  test('a Zigbee data frame: the NWK extended source gives the IEEE address', () => {
    // 00:17:1b:05:04:03:02:01, least significant octet first on air.
    const ieee = [0x01, 0x02, 0x03, 0x04, 0x05, 0x1b, 0x17, 0x00];
    const frame = [
      0x41,
      0x88,
      9,
      0x62,
      0x1a,
      0x00,
      0x00,
      0x34,
      0x12, // data, PAN compressed, short dst/src
      0x08,
      0x10,
      0x00,
      0x00,
      0x34,
      0x12,
      30,
      5,
      ...ieee, // NWK: version 2, ext source
      0xaa,
      0,
      0,
    ];
    const [o] = observations(packet('zigbee', frame));
    expect(o).toMatchObject({
      key: '15p4:1a62/1234',
      role: 'device',
      details: {
        'IEEE address': { value: '00:17:1b:05:04:03:02:01' },
        'NWK security': { value: 'off' },
      },
    });
    expect(vendorKeys(o)).toEqual(['m:00171b050403']);
  });
  test('acknowledgements carry no source', () => {
    expect(observations(packet('15p4', [0x02, 0x00, 1, 0, 0]))).toEqual([]);
  });
});

describe('LoRaWAN', () => {
  test('an uplink: DevAddr and its NetID type, the layout marked as inferred', () => {
    const frame = [0x40, 0x34, 0x12, 0x0b, 0x26, 0x00, 0x01, 0x00, 1, 0xaa, 0xbb, 0xcc, 0xdd];
    const [o] = observations(packet('lora', frame));
    expect(o).toMatchObject({
      key: 'lorawan:260B1234',
      role: 'end device',
      details: { Network: { value: 'NetID type 0, NwkID 0x13' }, Frame: { source: 'inferred' } },
    });
  });
  test('NetID types from the DevAddr prefix', () => {
    expect(devAddrNetwork(0x260b1234)).toEqual({ type: 0, nwkId: 0x13 });
    expect(devAddrNetwork((0xe0000000 | (5 << 17)) >>> 0)).toEqual({ type: 3, nwkId: 5 });
  });
  test('a join request names the DevEUI; downlinks and private payloads name nobody', () => {
    const join = [
      0x00,
      ...[8, 7, 6, 5, 4, 3, 2, 1],
      ...[0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11],
      0,
      0,
      1,
      2,
      3,
      4,
    ];
    expect(observations(packet('lora', join))[0]).toMatchObject({
      key: 'lorawan:11:22:33:44:55:66:77:88',
      role: 'end device (joining)',
    });
    expect(observations(packet('lora', [0x60, 1, 2, 3, 4, 0, 0, 0, 1, 2, 3, 4]))).toEqual([]);
    expect(observations(packet('lora', [0x41, 1, 2, 3, 4, 0, 0, 0, 1, 2, 3, 4]))).toEqual([]);
  });
});

test('cells and satellites carry their own measurements', () => {
  const [cell] = observations(
    packet('lte', [], { frequencyHz: 806_000_000, ltePci: 302, lteRsrpDb: -71.5, lteSnrDb: 12 }),
  );
  expect(cell).toMatchObject({
    key: 'lte:806/302',
    role: 'cell',
    level: { value: -71.5, kind: 'RSRP dBFS' },
  });
  const [sat] = observations(packet('gps', [], { gpsPrn: 12, gpsCn0: 41 }));
  expect(sat).toMatchObject({ key: 'gps:12', level: { value: 41, kind: 'C/N0 dB-Hz' } });
});

describe('Inventory', () => {
  const ap = beacon('24:a4:3c:01:02:03', [...ie(0, [...Buffer.from('HomeNet')]), ...ie(3, [1])]);
  test('one device across tunings: frames, channels, first/last seen and best level', () => {
    const inventory = new Inventory();
    inventory.add(packet('wifi', ap, { time: 1000, frequencyHz: 2_412_000_000 }), -40);
    inventory.add(packet('wifi', ap, { time: 5000, frequencyHz: 2_417_000_000 }), -55);
    const [d] = inventory.list();
    expect(d).toMatchObject({
      key: 'wifi-ap:24:a4:3c:01:02:03',
      frames: 2,
      firstSeen: 1000,
      lastSeen: 5000,
      channels: [1],
      frequenciesMHz: [2412, 2417],
      level: { best: -40, last: -55, kind: 'channel dBFS' },
    });
  });
  test('vendor names arrive later and apply to every device with that key', () => {
    const inventory = new Inventory();
    inventory.add(packet('wifi', ap));
    expect(inventory.pendingVendorKeys()).toEqual(['m:24a43c010203']);
    inventory.applyVendors(['m:24a43c010203'], { 'm:24a43c010203': 'Ubiquiti Inc' });
    expect(inventory.list()[0].vendor).toEqual({ name: 'Ubiquiti Inc', source: 'oui' });
    // Asked once: an unknown answer is not asked again.
    const other = new Inventory();
    other.add(packet('wifi', ap));
    other.applyVendors(['m:24a43c010203'], {});
    expect(other.pendingVendorKeys()).toEqual([]);
    expect(other.list()[0].vendor).toBeUndefined();
  });
  test('a frame level measured by the receiver is the device level, kept over the channel peak', () => {
    const inventory = new Inventory();
    inventory.add(packet('wifi', ap, { levelDb: -52.5 }), -30);
    inventory.add(packet('wifi', ap, { levelDb: -48 }), -20);
    inventory.add(packet('wifi', ap), -10);
    expect(inventory.list()[0].level).toEqual({ best: -48, last: -48, kind: 'frame dBFS' });
  });
  test('a device measurement is kept over the channel peak', () => {
    const inventory = new Inventory();
    const lte = packet('lte', [], { frequencyHz: 806_000_000, ltePci: 302, lteRsrpDb: -80 });
    inventory.add(lte, -20);
    inventory.add({ ...lte, lteRsrpDb: undefined }, -10);
    expect(inventory.list()[0].level).toEqual({ best: -80, last: -80, kind: 'RSRP dBFS' });
  });
  test('the report and CSV carry each device with where its details came from', () => {
    const inventory = new Inventory();
    inventory.add(
      packet('wifi', data(0x01, '24:a4:3c:01:02:03', 'da:a1:19:00:00:01', 'ff:ff:ff:ff:ff:ff')),
    );
    const [d] = inventory.list();
    expect(deviceReport(d)).toMatchObject({
      key: 'wifi-sta:da:a1:19:00:00:01',
      name: null,
      vendor: null,
      links: ['wifi-ap:24:a4:3c:01:02:03'],
    });
    const csv = devicesCsv([d]).split('\r\n');
    expect(csv[0]).toContain('protocol,address,role,name,vendor');
    expect(csv[1]).toContain('MAC: randomized (locally administered) (inferred)');
  });
});
