// The live signal report: Find activity's emissions as sortable rows and as
// CSV for a spreadsheet or case file. Sweep times are milliseconds since the
// epoch; NaN means only the accumulated averages showed the emission.
import { likelyUses, type Region } from './bandplan';
import type { DiscoveryState } from './discovery';
import type { Emission } from './sweep';
import type { Device } from './inventory';
import { compareDevices, type Baseline } from './baseline';
import { frontOf, gainText } from './agc';
import { backedOffSpans, clippedSpans } from './sweep';

export const mhz = (hz: number) => (hz / 1e6).toFixed(3);
export const widthText = (hz: number) =>
  hz >= 1e6 ? `${(hz / 1e6).toFixed(1)} MHz` : `${Math.round(hz / 1e3)} kHz`;
// Sweep times relative to the latest frame: within one 500 ms frame is "now".
export const seenAgo = (ms: number, latest: number) => {
  if (Number.isNaN(ms)) return '—';
  const s = Math.max(0, (latest - ms) / 1000);
  if (s < 1) return 'now';
  if (s < 90) return `${Math.round(s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${(s / 3600).toFixed(1)} h ago`;
};
export const elapsedText = (s: number) =>
  s < 60 ? `${s.toFixed(0)} s` : `${Math.floor(s / 60)} min ${Math.floor(s % 60)} s`;

export type ReportSort = 'frequency' | 'lastSeen' | 'peak' | 'activity';
export const reportSorts: { value: ReportSort; label: string }[] = [
  { value: 'frequency', label: 'Frequency' },
  { value: 'lastSeen', label: 'Last seen' },
  { value: 'peak', label: 'Peak' },
  { value: 'activity', label: 'On air' },
];

/** Seen above the floor within this long of the latest sweep frame. */
export const activeWindowMs = 10_000;
export const activeNow = (e: Emission, latest: number) => latest - e.lastSeen <= activeWindowMs;

export function sortEmissions(emissions: Emission[], by: ReportSort): Emission[] {
  // Latest, strongest and busiest first; NaN (never seen in a frame) last.
  const key = (e: Emission) =>
    by === 'lastSeen' ? e.lastSeen : by === 'peak' ? e.peak : e.activity;
  return [...emissions].sort((a, b) => {
    if (by === 'frequency') return a.centerHz - b.centerHz;
    const x = key(a),
      y = key(b);
    if (Number.isNaN(x) || Number.isNaN(y)) return Number.isNaN(x) ? (Number.isNaN(y) ? 0 : 1) : -1;
    return y - x || a.centerHz - b.centerHz;
  });
}

const iso = (ms: number) => (Number.isNaN(ms) ? '' : new Date(ms).toISOString());
// RFC 4180: quote every field that holds a comma, quote or line break.
const field = (value: string | number) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** One row per emission: identification is the decoder candidates when there
 * are any, else the band plan's likely uses. */
export function activityCsv(emissions: Emission[], confirmed: Set<string>, region: Region): string {
  const header = [
    'center_mhz',
    'low_mhz',
    'high_mhz',
    'width_khz',
    'peak_dbfs',
    'mean_dbfs',
    'above_floor_db',
    'on_air_percent',
    'first_seen',
    'last_seen',
    'identified_as',
    'basis',
    'confirmed',
    'likely_receiver_spur',
  ];
  const rows = emissions.map((e) => {
    const uses = e.spur ? [] : likelyUses(e.centerHz, region);
    const decoded = e.candidates.filter((c) => confirmed.has(c.group));
    const named = decoded.length ? decoded : e.candidates;
    return [
      (e.centerHz / 1e6).toFixed(4),
      (e.lowHz / 1e6).toFixed(4),
      (e.highHz / 1e6).toFixed(4),
      (e.bandwidthHz / 1e3).toFixed(1),
      e.peak.toFixed(1),
      e.mean.toFixed(1),
      e.excess.toFixed(1),
      Math.round(100 * e.activity),
      iso(e.firstSeen),
      iso(e.lastSeen),
      named.length ? named.map((c) => c.label).join(' / ') : uses.map((u) => u.label).join(' / '),
      decoded.length
        ? 'decoder'
        : named.length
          ? 'band/width/raster'
          : uses.length
            ? `band plan (${region})`
            : '',
      decoded.length ? 'yes' : 'no',
      e.spur ? 'yes' : 'no',
    ].map(field);
  });
  return [header, ...rows].map((r) => r.join(',')).join('\r\n') + '\r\n';
}

// Everything measured, for the case file and the data tee: the emissions with
// their candidate protocols, and each decoder tuning with its frame counts.
/** Device changes since a kept baseline, for the report. */
export function sinceBaseline(baseline: Baseline, state: DiscoveryState) {
  const c = compareDevices(baseline, state);
  const brief = (d: { key: string; label: string }) => ({ key: d.key, label: d.label });
  return {
    baselineRecordedAt: baseline.recordedAt,
    devicesCompared: c.devicesCompared,
    newDevices: c.newDevices.map(brief),
    changedDevices: c.changedDevices,
    // Gone is final only once the run completes.
    goneDevices: state.phase === 'complete' ? c.goneDevices.map(brief) : [],
  };
}

export function activityReport(state: DiscoveryState, region: Region, baseline?: Baseline | null) {
  return {
    recordedAt: new Date().toISOString(),
    phase: state.phase,
    profile: state.profile ?? 'normal',
    ...(state.pass ? { watchPasses: state.pass } : {}),
    ranges: state.ranges,
    sweptSeconds: state.swept,
    passes: state.occupancy.passes,
    lnaGain: state.occupancy.lna,
    vgaGain: state.occupancy.vga,
    // HackRF: 5 MHz sweep slices whose front end clipped in at least 5% of sweeps.
    sweepClipped: clippedSpans(state.occupancy).map((c) => ({
      lowMHz: c.low,
      highMHz: c.high,
      share: c.share,
    })),
    // HackRF: bands swept again lower because the first sweep clipped there;
    // their levels are raised by offsetDb to read as at lnaGain/vgaGain.
    sweepBackoff: backedOffSpans(state.occupancy).map((b) => ({
      lowMHz: b.low,
      highMHz: b.high,
      gain: gainText(b.gain),
      offsetDb: b.offsetDb,
    })),
    bandPlan: region,
    emissions: state.emissions.map((e) => ({
      lowHz: e.lowHz,
      highHz: e.highHz,
      peakDbfs: e.peak,
      meanDbfs: e.mean,
      aboveFloorDb: e.excess,
      activity: e.activity,
      firstSeen: Number.isNaN(e.firstSeen) ? null : new Date(e.firstSeen).toISOString(),
      lastSeen: Number.isNaN(e.lastSeen) ? null : new Date(e.lastSeen).toISOString(),
      likelySpur: e.spur,
      ...(e.clipped !== undefined ? { sweepClippedShare: e.clipped } : {}),
      likelyUses: e.spur ? [] : likelyUses(e.centerHz, region).map((u) => u.label),
      candidates: e.candidates.map((c) => ({
        label: c.label,
        frequencyMHz: c.frequency,
        confirmed: state.confirmed.has(c.group),
      })),
    })),
    // Every transmitter heard in a valid frame (see src/lib/inventory.ts).
    devices: (state.devices ?? []).map(deviceReport),
    ...(baseline ? { sinceBaseline: sinceBaseline(baseline, state) } : {}),
    // What was listened to: a device absent from this list may simply be on
    // a channel or band that was not tuned.
    coverage: {
      sweptMHz: state.ranges,
      tuned: [...state.results.values()]
        .filter((r) => r.state !== 'waiting')
        .map((r) => ({
          decoder: r.config.decoder,
          frequencyMHz: r.config.frequency,
          seconds: r.dwell,
        })),
    },
    decoding: [...state.results.values()].map((r) => ({
      label: r.label,
      frequencyMHz: r.config.frequency,
      decoder: r.config.decoder,
      // The HackRF gain this tuning ended at, and how many steps the slow AGC
      // lowered it after overload.
      ...((r.config.backend ?? 'hackrf') === 'hackrf'
        ? { gain: gainText(frontOf(r.config)), gainSteps: r.gainSteps ?? 0 }
        : {}),
      packets: r.packets,
      valid: r.valid,
      invalid: r.invalid,
      cells: r.cells,
      cellQuality: r.cellQuality,
      state: r.state,
      error: r.error,
    })),
  };
}

export function deviceReport(d: Device) {
  return {
    key: d.key,
    protocol: d.protocol,
    address: d.address,
    role: d.role,
    name: d.name ?? null,
    vendor: d.vendor ?? null,
    details: d.details,
    channels: d.channels,
    frequenciesMHz: d.frequenciesMHz,
    level: d.level ?? null,
    firstSeen: new Date(d.firstSeen).toISOString(),
    lastSeen: new Date(d.lastSeen).toISOString(),
    frames: d.frames,
    links: d.links ?? [],
  };
}

/** One row per device, for a spreadsheet or case file. */
export function devicesCsv(devices: Device[]): string {
  const header = [
    'protocol',
    'address',
    'role',
    'name',
    'vendor',
    'vendor_source',
    'channels',
    'frequencies_mhz',
    'level_best',
    'level_kind',
    'first_seen',
    'last_seen',
    'frames',
    'details',
  ];
  const rows = devices.map((d) =>
    [
      d.protocol,
      d.address,
      d.role,
      d.name ?? '',
      d.vendor?.name ?? '',
      d.vendor?.source ?? '',
      d.channels.join(' '),
      d.frequenciesMHz.join(' '),
      d.level ? d.level.best.toFixed(1) : '',
      d.level?.kind ?? '',
      new Date(d.firstSeen).toISOString(),
      new Date(d.lastSeen).toISOString(),
      d.frames,
      Object.entries(d.details)
        .map(([k, v]) => `${k}: ${v.value}${v.source === 'decoded' ? '' : ` (${v.source})`}`)
        .join('; '),
    ].map(field),
  );
  return [header, ...rows].map((r) => r.join(',')).join('\r\n') + '\r\n';
}
