// A Discovery scan as files for others: the valid frames it heard as one
// PCAPNG, and a plain-text report in the manner of nmap's output: when and
// how it ran, what was and was not listened to, then each device.
import { gainLabel, type Changes } from './baseline';
import { frontOf, gainText } from './agc';
import { backedOffSpans, clippedSpans } from './sweep';
import { pcapUnsupported, writePcapng } from './capture';
import type { DiscoveryState } from './discovery';
import type { Device } from './inventory';
import { iqFrames } from './iq';
import type { NativePacket } from './types';

/** The scan's valid frames as PCAPNG, one interface per link type. Frames
 * with no PCAP link type (GPS, DSRC, ESB) are counted, not written. */
export function scanPcap(packets: readonly NativePacket[]) {
  const frames = iqFrames(packets);
  const written = frames.filter((f) => !pcapUnsupported(f));
  return {
    bytes: written.length ? writePcapng(written) : null,
    frames: written.length,
    noLinkType: frames.length - written.length,
  };
}

const PROTOCOLS: Record<string, string> = {
  wifi: 'Wi-Fi',
  ble: 'Bluetooth LE',
  zigbee: 'Zigbee / 802.15.4',
  '15p4': 'Zigbee / 802.15.4',
  lora: 'LoRaWAN',
  lte: 'LTE',
  nr: '5G NR',
  gps: 'GPS',
  esb: 'Enhanced ShockBurst',
};
const ORDER = ['lte', 'nr', 'wifi', 'ble', 'zigbee', 'lora', 'esb', 'gps'];
const family = (p: string) => (p === '15p4' ? 'zigbee' : p);

function level(d: Device) {
  if (!d.level) return '-';
  const v = d.level.best.toFixed(d.level.kind === 'C/N0 dB-Hz' ? 0 : 1);
  return d.level.kind === 'RSRP dBFS'
    ? `RSRP ${v}`
    : d.level.kind === 'C/N0 dB-Hz'
      ? `C/N0 ${v}`
      : d.level.kind === 'frame dBFS'
        ? `${v}`
        : `${v} ch`;
}
function ago(ms: number, latest: number) {
  const s = Math.max(0, Math.round((latest - ms) / 1000));
  return s < 60
    ? `${s}s ago`
    : s < 3600
      ? `${Math.round(s / 60)}m ago`
      : `${Math.round(s / 3600)}h ago`;
}
const DETAIL_ORDER = [
  'Security',
  'Standard',
  'Address type',
  'Advertising',
  'Services',
  'TX power',
  'PAN',
  'IEEE address',
  'Joining',
  'Network',
  'Networks',
  'TAC',
  'Cell ID',
  'MAC',
];
function about(d: Device) {
  const parts: string[] = [];
  if (d.name) parts.push(`"${d.name}"`);
  for (const k of DETAIL_ORDER) {
    const detail = d.details[k];
    if (detail)
      parts.push(detail.source === 'decoded' ? detail.value : `${detail.value} (${detail.source})`);
  }
  return parts.join(' · ');
}
function table(rows: string[][]) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  return rows.map((r) =>
    r
      .map((cell, c) => (c === r.length - 1 ? cell : cell.padEnd(widths[c])))
      .join('  ')
      .trimEnd(),
  );
}

/** What this run did not listen to, so the report never reads as complete. */
export function coverageGaps(state: DiscoveryState) {
  const gaps: string[] = [];
  const covers = (low: number, high: number) => state.ranges.some(([a, b]) => a < high && b > low);
  if (!state.targets.length && state.phase === 'complete')
    gaps.push('no decoder confirmation (sweep only)');
  if (covers(5150, 5895) && !state.searches?.wifi5)
    gaps.push('5 GHz Wi-Fi channels without sweep energy (search off)');
  // FDD NR bands lie between 617 and 2690 MHz (n71 to n7), TDD up to 3800.
  if (covers(617, 3800) && !state.searches?.nr)
    gaps.push('5G NR cells below the noise (band search off)');
  const clipped = clippedSpans(state.occupancy);
  if (clipped.length)
    gaps.push(
      `weak signals near strong ones where the sweep overloaded (${clipped
        .map(
          (c) =>
            `${c.low.toFixed(0)}-${c.high.toFixed(0)} MHz in ${Math.round(c.share * 100)}% of sweeps`,
        )
        .join(', ')})`,
    );
  if (state.profile === 'quick') gaps.push('quick profile: fewer tunings, shorter listens, no GPS');
  const uncovered = [
    [2400, 2483.5, 'the 2.4 GHz ISM band'],
    [863, 870, 'the 868 MHz SRD band'],
    [1575, 1576, 'GPS L1'],
  ].filter(([low, high]) => !covers(low as number, high as number));
  for (const [, , name] of uncovered) gaps.push(`${name} (not in the selected bands)`);
  gaps.push(
    'transmitters that were silent while their channel was tuned, encrypted or proprietary links no decoder reads, and protocols Airwolf does not decode (GSM, UMTS, DECT, Z-Wave and others)',
  );
  return gaps;
}

/** The scan as nmap-style text. */
export function scanReportText(
  state: DiscoveryState,
  options: { recordedAt?: Date; changes?: Changes | null; baselineAt?: string } = {},
) {
  const at = options.recordedAt ?? new Date();
  const lines: string[] = [];
  const tuned = [...state.results.values()].filter((r) => r.state !== 'waiting');
  const byDecoder = new Map<string, number>();
  for (const r of tuned) {
    const name = PROTOCOLS[r.config.decoder ?? ''] ?? r.config.decoder ?? '?';
    byDecoder.set(name, (byDecoder.get(name) ?? 0) + 1);
  }
  lines.push(`Airwolf Discovery report, ${at.toISOString()}`);
  lines.push(
    `Profile ${state.profile ?? 'normal'} · ${state.phase}${state.pass && state.pass > 1 ? ` · ${state.pass} watch passes` : ''}`,
  );
  lines.push(
    `Swept ${state.ranges.map(([a, b]) => `${a}-${b} MHz`).join(', ')} for ${state.swept.toFixed(0)} s · ${gainLabel(state)}`,
  );
  lines.push(
    `Listened on ${tuned.length} ${tuned.length === 1 ? 'tuning' : 'tunings'}${
      byDecoder.size ? ` (${[...byDecoder].map(([name, n]) => `${name} ${n}`).join(', ')})` : ''
    } · ${state.emissions.filter((e) => !e.spur).length} emissions in the sweep`,
  );
  for (const b of backedOffSpans(state.occupancy))
    lines.push(
      `Sweep overloaded at ${b.low}-${b.high} MHz: swept again at ${gainText(b.gain)} (${b.offsetDb} dB less gain there)`,
    );
  const lowered = tuned.filter((r) => r.gainSteps);
  if (lowered.length)
    lines.push(
      `Gain lowered after overload on ${lowered.length} ${lowered.length === 1 ? 'tuning' : 'tunings'}: ${lowered
        .map((r) => `${r.label} (${gainText(frontOf(r.config))})`)
        .join('; ')}`,
    );
  lines.push(`Not covered: ${coverageGaps(state).join('; ')}.`);
  const devices = state.devices;
  const latest = devices.reduce((m, d) => Math.max(m, d.lastSeen), 0);
  const changes = options.changes;
  const mark = new Map<string, string>([
    ...(changes?.newDevices.map((d): [string, string] => [d.key, 'new']) ?? []),
    ...(changes?.changedDevices.map((d): [string, string] => [d.key, 'changed']) ?? []),
  ]);
  for (const protocol of ORDER) {
    const group = devices.filter((d) => family(d.protocol) === protocol);
    if (!group.length) continue;
    group.sort(
      (a, b) =>
        (b.level?.best ?? -Infinity) - (a.level?.best ?? -Infinity) ||
        a.address.localeCompare(b.address),
    );
    lines.push('');
    lines.push(
      `${PROTOCOLS[protocol]}: ${group.length} ${group.length === 1 ? 'device' : 'devices'}`,
    );
    const rows = [
      ['ADDRESS', 'ROLE', 'CH', 'LEVEL', 'SEEN', 'FRAMES', 'VENDOR', 'DETAILS'],
      ...group.map((d) => [
        `${mark.has(d.key) ? '* ' : ''}${d.address}`,
        d.role,
        d.channels.join(',') || '-',
        level(d),
        ago(d.lastSeen, latest),
        String(d.frames),
        d.vendor?.name ?? '-',
        `${about(d)}${mark.has(d.key) ? ` [${mark.get(d.key)}]` : ''}`,
      ]),
    ];
    for (const line of table(rows)) lines.push(`  ${line}`);
  }
  if (changes && options.baselineAt) {
    lines.push('');
    if (!changes.devicesCompared)
      lines.push(
        `Since the baseline of ${options.baselineAt}: devices not compared (older baseline).`,
      );
    else {
      lines.push(
        `Since the baseline of ${options.baselineAt}: ${changes.newDevices.length} new, ${changes.changedDevices.length} changed, ${changes.goneDevices.length} gone (* above)`,
      );
      for (const d of changes.changedDevices)
        lines.push(
          `  changed  ${d.label}: ${d.changes.map((c) => `${c.trait} ${c.was} -> ${c.now}`).join(', ')}`,
        );
      for (const d of changes.goneDevices) lines.push(`  gone     ${d.label}`);
    }
  }
  lines.push('');
  lines.push(
    `${devices.length} ${devices.length === 1 ? 'device' : 'devices'} heard in valid frames. Levels are dBFS, uncalibrated: plain numbers are the mean power over the device's own frames (whole sampled band), "ch" the tuned channel's peak while it was heard, not the device alone. A device missing here was not heard on these tunings; that does not show it is absent.`,
  );
  return lines.join('\n') + '\n';
}
