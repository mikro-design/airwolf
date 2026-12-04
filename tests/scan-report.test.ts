import { expect, test } from 'vitest';
import { compare, snapshot } from '../src/lib/baseline';
import { readPcap } from '../src/lib/capture';
import type { DiscoveryState } from '../src/lib/discovery';
import { Inventory } from '../src/lib/inventory';
import { coverageGaps, scanPcap, scanReportText } from '../src/lib/scan-report';
import { Occupancy } from '../src/lib/sweep';
import type { NativePacket } from '../src/lib/types';

const macBytes = (text: string) => text.split(':').map((x) => parseInt(x, 16));
const packet = (
  protocol: NativePacket['protocol'],
  bytes: number[],
  extra: Partial<NativePacket> = {},
) =>
  ({
    protocol,
    bytes,
    time: Date.parse('2026-12-03T12:00:00Z'),
    channel: 6,
    frequencyHz: 2_437_000_000,
    sampleRateHz: 20e6,
    firstSample: 0,
    endSample: 1,
    integrity: 'valid',
    ...extra,
  }) as NativePacket;
// A beacon (SSID HomeNet, channel 6, open) with a correct FCS is not needed
// here: the report reads the inventory, the PCAP keeps bytes as heard.
const beacon = [
  0x80,
  0,
  0,
  0,
  ...Array(6).fill(0xff),
  ...macBytes('24:a4:3c:01:02:03'),
  ...macBytes('24:a4:3c:01:02:03'),
  0x10,
  0,
  ...Array(8).fill(0),
  0x64,
  0,
  0x01,
  0,
  0,
  7,
  ...Buffer.from('HomeNet'),
  3,
  1,
  6,
  0,
  0,
  0,
  0,
];
const advertisement = [
  0xd6, 0xbe, 0x89, 0x8e, 0x40, 11, 1, 0, 0, 0xee, 0xff, 0xc0, 4, 0x09, 0x54, 0x61, 0x67, 0, 0, 0,
];

function state(devices: NativePacket[], extra: Partial<DiscoveryState> = {}): DiscoveryState {
  const inventory = new Inventory();
  for (const p of devices) inventory.add(p, -42);
  inventory.applyVendors(['m:24a43c010203'], { 'm:24a43c010203': 'Ubiquiti Inc' });
  const occupancy = new Occupancy();
  occupancy.lna = 40;
  occupancy.vga = 24;
  const row = (decoder: string, frequency: number) => ({
    id: `${decoder}@${frequency}`,
    label: decoder,
    protocol: decoder,
    config: { decoder, frequency },
    state: 'complete',
  });
  return {
    phase: 'complete',
    ranges: [[2400, 2500]],
    occupancy,
    emissions: [],
    targets: [{} as never],
    results: new Map([row('wifi', 2437), row('ble', 2402)].map((r) => [r.id, r as never])),
    confirmed: new Set(),
    swept: 10,
    seconds: 10,
    devices: inventory.list(),
    profile: 'normal',
    searches: { wifi5: false, nr: false },
    ...extra,
  };
}

test('the text report: how it ran, what it did not cover, then devices by protocol', () => {
  const s = state([
    packet('wifi', beacon),
    packet('ble', advertisement, { channel: 37, frequencyHz: 2402e6 }),
  ]);
  const text = scanReportText(s, { recordedAt: new Date('2026-12-03T12:00:05Z') });
  expect(text).toContain('Airwolf Discovery report, 2026-12-03T12:00:05.000Z');
  expect(text).toContain('Profile normal · complete');
  expect(text).toContain('Swept 2400-2500 MHz for 10 s · HackRF LNA 40 VGA 24');
  expect(text).toContain('Listened on 2 tunings (Wi-Fi 1, Bluetooth LE 1)');
  expect(text).toMatch(/Not covered: .*5G NR cells below the noise.*the 868 MHz SRD band.*GPS L1/);
  expect(text).toContain('Wi-Fi: 1 device');
  expect(text).toMatch(
    /24:a4:3c:01:02:03 +access point +6 +-42\.0 ch +0s ago +1 +Ubiquiti Inc +"HomeNet" · Open/,
  );
  expect(text).toContain('Bluetooth LE: 1 device');
  expect(text).toMatch(/c0:ff:ee:00:00:01 +advertiser .*"Tag" · random static · ADV_IND/);
  // LTE first, then Wi-Fi, then BLE: the order of the protocol sections.
  expect(text.indexOf('Wi-Fi:')).toBeLessThan(text.indexOf('Bluetooth LE:'));
  expect(text).toContain('does not show it is absent');
});

test('changes since the baseline are marked and listed', () => {
  const before = state([packet('wifi', beacon)]);
  const kept = snapshot(before);
  const later = state([packet('ble', advertisement, { channel: 37, frequencyHz: 2402e6 })]);
  const text = scanReportText(later, { changes: compare(kept, later), baselineAt: 'yesterday' });
  expect(text).toMatch(/\* c0:ff:ee:00:00:01 .*\[new\]/);
  expect(text).toContain('Since the baseline of yesterday: 1 new, 0 changed, 1 gone');
  expect(text).toContain('gone     Wi-Fi access point “HomeNet” (24:a4:3c:01:02:03)');
});

test('coverage gaps follow the bands, searches and profile', () => {
  const s = state([], {
    ranges: [[700, 6000]],
    profile: 'quick',
    searches: { wifi5: true, nr: true },
  });
  const gaps = coverageGaps(s).join('; ');
  expect(gaps).not.toContain('5 GHz Wi-Fi');
  expect(gaps).not.toContain('below the noise');
  expect(gaps).not.toContain('not in the selected bands');
  expect(gaps).toContain('quick profile');
  expect(coverageGaps(state([])).join('; ')).toContain(
    'the 868 MHz SRD band (not in the selected bands)',
  );
});

test('the scan PCAP holds every valid frame with a link type, counting the rest', () => {
  const pcap = scanPcap([
    packet('wifi', beacon),
    packet('ble', advertisement, { channel: 37, frequencyHz: 2402e6 }),
    packet('gps', [1, 2, 3], { gpsPrn: 12 }),
  ]);
  expect(pcap.frames).toBe(2);
  expect(pcap.noLinkType).toBe(1);
  const back = readPcap(pcap.bytes!.buffer as ArrayBuffer);
  expect(back.map((f) => f.protocol).sort()).toEqual(['ble', 'wifi']);
  expect(back.find((f) => f.protocol === 'wifi')!.bytes).toEqual(beacon);
  expect(scanPcap([packet('gps', [1], { gpsPrn: 3 })]).bytes).toBeNull();
});
