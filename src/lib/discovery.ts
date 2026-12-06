// Find signals without choosing channels: one wideband sweep maps where the
// energy is, then the decoders confirm what each emission is. The HackRF
// sweeps in firmware; the Pluto worker steps through the same plan. All IQ
// and DSP stay native; only sweep frames and decoded packets reach this side.
import { confirms } from './findings';
import { Inventory, type Device } from './inventory';
import { Survey, type SurveyResult, type SurveyTarget } from './forensics';
import {
  frontOf,
  gainDb,
  lowered,
  maxGainSteps,
  overloaded,
  quiet,
  raised,
  sweepClipShare,
} from './agc';
import {
  Occupancy,
  backedOffRange,
  rangeClipShare,
  type Span,
  detect,
  sweepRanges,
  verificationTargets,
  sensitiveFrontEnd,
  nrBandSearch,
  nrBandSearchDwell,
  wifi24Channels,
  wifi5SearchChannels,
  wifiDwell,
  type DiscoveryTarget,
  type Emission,
  type FrontEnd,
  type SweepPreset,
} from './sweep';
import type { Region } from './bandplan';
import { nrSearchSpanMHz } from './nr';
import type { NativePacket, RadioBridge, RadioConfig, RadioStatus } from './types';

/** How long a band is swept again at lower gain after overload. */
const resweepMs = 2000;

// The FSW's continuous capture lengths (electron/fsw.cjs).
const fswCaptureMs = [20, 50, 200, 1000];

export type DiscoveryPhase = 'sweeping' | 'verifying' | 'complete' | 'stopped' | 'error';
export interface DiscoveryState {
  phase: DiscoveryPhase;
  ranges: [number, number][];
  occupancy: Occupancy;
  emissions: Emission[];
  targets: DiscoveryTarget[];
  /** Decoder results by target id. */
  results: Map<string, SurveyResult>;
  /** Candidate groups a decoder has confirmed with valid frames. */
  confirmed: Set<string>;
  /** Seconds swept so far, of `seconds` (0: until stopped). */
  swept: number;
  seconds: number;
  /** HackRF sweep front-end RF amplifier (+14 dB); sweep frames carry only LNA/VGA. */
  amp?: boolean;
  /** Every transmitter heard in a valid frame, merged across tunings. */
  devices: Device[];
  /** The scan profile it runs with (absent: normal). */
  profile?: ScanProfile;
  /** Watch: the decoder pass now running, from 1. */
  pass?: number;
  /** The optional channel searches this run made. */
  searches?: { wifi5: boolean; nr: boolean };
  /** Valid frames kept for the scan's PCAP, and those past the cap. */
  captured?: { kept: number; dropped: number };
  error?: string;
}

/** How hard a scan listens, like nmap's timing templates. */
export type ScanProfile = 'quick' | 'normal' | 'thorough' | 'watch';
export const scanProfiles: { value: ScanProfile; label: string; title: string }[] = [
  {
    value: 'quick',
    label: 'Quick',
    title:
      'Shorter decoder listens, Wi-Fi 2.4 GHz channels 1, 6 and 11 plus those with energy, no BLE data channels, at most 12 tunings besides the BLE advertising channels (shared across protocols), no GPS. Misses more.',
  },
  { value: 'normal', label: 'Normal', title: 'Every tuning the sweep calls for, once.' },
  {
    value: 'thorough',
    label: 'Thorough',
    title:
      'Twice as long on each tuning, the 5 GHz Wi-Fi and 5G band searches, then a second listen wherever devices were heard, for more clients and names. Several minutes longer.',
  },
  {
    value: 'watch',
    label: 'Watch',
    title:
      'After one normal scan, keeps listening on the same tunings, pass after pass, until stopped: devices update as they come and go. The sweep is not repeated.',
  },
];
/** Protocols whose listen time a profile scales: the burst-heard ones. Cells
 * need their full broadcast cycle, GPS its 30 s. */
const scalable = new Set(['wifi', 'ble', 'zigbee', '15p4', 'lora', 'esb']);
export const quickWifiChannels = [2412, 2437, 2462];
export const quickMaxTargets = 12;
/** At most this many valid frames, and this many frame bytes in all, are
 * kept for a scan's PCAP (a long Watch would otherwise grow without bound;
 * frame bytes are held as numbers, 8 bytes each); later ones are counted. */
export const capturedFrameCap = 50_000;
export const capturedByteCap = 4_000_000;
const scaled = (t: DiscoveryTarget, factor: number, min = 1): DiscoveryTarget =>
  scalable.has(t.candidate.protocol) ? { ...t, dwell: Math.max(min, t.dwell * factor) } : t;
/** A tuning's result over several Watch passes: what this pass heard added
 * to what earlier passes did (counts summed, cells, networks and devices
 * united), so the findings keep everything heard while watching. */
export function mergeRow(before: SurveyResult | undefined, now: SurveyResult): SurveyResult {
  if (!before) return now;
  const frames = <T extends { frames: number }>(a?: Record<string, T>, b?: Record<string, T>) => {
    if (!a && !b) return undefined;
    const out: Record<string, T> = { ...a };
    for (const [k, v] of Object.entries(b ?? {}))
      out[k] = { ...out[k], ...v, frames: (a?.[k]?.frames ?? 0) + v.frames };
    return out;
  };
  return {
    ...now,
    samples: before.samples + now.samples,
    peak:
      before.peak === null
        ? now.peak
        : now.peak === null
          ? before.peak
          : Math.max(before.peak, now.peak),
    packets: before.packets + now.packets,
    valid: before.valid + now.valid,
    invalid: before.invalid + now.invalid,
    unchecked: before.unchecked + now.unchecked,
    cells: [...new Set([...before.cells, ...now.cells])].sort((a, b) => a - b),
    cellQuality:
      before.cellQuality || now.cellQuality
        ? { ...before.cellQuality, ...now.cellQuality }
        : undefined,
    ssbFrequencies:
      before.ssbFrequencies || now.ssbFrequencies
        ? { ...before.ssbFrequencies, ...now.ssbFrequencies }
        : undefined,
    cellNetworks:
      before.cellNetworks || now.cellNetworks
        ? { ...before.cellNetworks, ...now.cellNetworks }
        : undefined,
    networks: frames(before.networks, now.networks),
    devices: frames(before.devices, now.devices),
    satellites: now.satellites ?? before.satellites,
    gainSteps: now.gainSteps ?? before.gainSteps,
  };
}
/** The decoder plan as a profile shapes it. */
export function shapeTargets(targets: DiscoveryTarget[], profile: ScanProfile) {
  if (profile === 'quick') {
    const kept = targets.filter(
      (t) =>
        t.config.decoder !== 'gps' &&
        !(
          t.group.startsWith('wifi24:') &&
          !t.emission &&
          !quickWifiChannels.includes(t.config.frequency)
        ),
    );
    const advertising = kept.filter((t) => t.group.startsWith('advertising:'));
    // BLE data channels name no device (only advertising does), and the cap
    // is shared round-robin across protocols, each in its own order: on real
    // air, Wi-Fi channels and BLE data candidates otherwise filled all 12 and
    // a busy 802.15.4 channel was never tuned.
    const queues = new Map<string, DiscoveryTarget[]>();
    for (const t of kept) {
      if (advertising.includes(t) || (t.config.decoder === 'ble' && !t.config.bleAdvertising))
        continue;
      const queue = queues.get(t.candidate.protocol) ?? [];
      queue.push(t);
      queues.set(t.candidate.protocol, queue);
    }
    const rest: DiscoveryTarget[] = [];
    while (rest.length < quickMaxTargets && [...queues.values()].some((q) => q.length))
      for (const queue of queues.values()) {
        const next = queue.shift();
        if (next && rest.length < quickMaxTargets) rest.push(next);
      }
    return [...advertising, ...rest].map((t) => scaled(t, 0.5));
  }
  if (profile === 'thorough') return targets.map((t) => scaled(t, 2));
  return targets;
}
export interface DiscoveryOptions {
  preset: SweepPreset;
  /** Sweep time; 0 sweeps continuously until finish() or stop(). */
  seconds: number;
  verify: boolean;
  /** Sweep and confirm with the RF amp and per-emission gain, instead of the
   * receiver's own LNA/VGA settings. */
  sensitive?: boolean;
  base: RadioConfig;
  /** Band plan: only LTE bands in service there are candidates. */
  region?: Region;
  /** Also search the region's NR bands for SS/PBCH blocks wherever the sweep
   * saw no energy: quiet 5G cells add none. Minutes longer; off by default. */
  nrSearch?: boolean;
  /** Also tune every 5 GHz Wi-Fi channel, for access points too weak or too
   * quiet for the sweep. About a minute longer; off by default. */
  wifi5Search?: boolean;
  /** Scan profile; default normal. Thorough implies both searches. */
  profile?: ScanProfile;
}

// NR: the SS/PBCH block is 240 subcarriers, 3.6 MHz at 15 kHz.
const bandwidths: Record<string, number> = {
  wifi: 18,
  ble: 2,
  zigbee: 3,
  lte: 1.4,
  nr: 3.6,
  lora: 0.5,
};
// BLE devices announce themselves on the three advertising channels, often too
// briefly for a wideband sweep to catch; whenever they are in range, listen.
const advertising = [2402, 2426, 2480];
// GPS arrives below the thermal noise floor: no sweep can see it, so whenever
// L1 is in range, listen for satellites. 30 s finds bit sync on any satellite
// a decoder could use; the navigation subframes that follow take longer.
const gpsL1 = 1575.42,
  gpsDwell = 30;
// The Pluto sweep is measured at one manual gain (so every tuning compares);
// sensitive mode uses this one, then lets the AD936x AGC set each decoder's.
const plutoSweepGainDb = 55;

export class Discovery {
  private cancelled = false;
  private finished = false;
  private wake?: () => void;
  private survey?: Survey;
  constructor(
    private radio: RadioBridge,
    private update: (state: DiscoveryState) => void,
    /** Vendor names by key (decoder worker tables); absent: no vendors. */
    private vendors?: (keys: string[]) => Promise<Record<string, string>>,
  ) {}

  /** End the sweep now and go on to confirmation, as if its time were up;
   * in Watch, end the decoder passes and complete. */
  finish() {
    this.finished = true;
    this.wake?.();
    if (this.watching) void this.survey?.stop();
  }
  private watching = false;
  /** The valid frames this run heard, in arrival order (up to the cap). */
  readonly packets: NativePacket[] = [];
  private capturedBytes = 0;

  stop() {
    this.cancelled = true;
    this.wake?.();
    return Promise.all([this.survey?.stop(), this.radio.stop()]).then(() => {});
  }

  async run({
    preset,
    seconds,
    verify,
    sensitive = true,
    base,
    region,
    nrSearch = false,
    wifi5Search = false,
    profile = 'normal',
  }: DiscoveryOptions): Promise<DiscoveryState> {
    if (profile === 'thorough') nrSearch = wifi5Search = true;
    const pluto = base.backend === 'pluto',
      analyzer = base.backend === 'fsw';
    if (analyzer && !base.fsw) throw new Error('Enter the FSW address first');
    // The FSW's capture settings for decoder tunings: continuous captures
    // (not UWB's triggered ones).
    const fswSettings = analyzer
      ? {
          ...base.fsw!,
          captureMs: fswCaptureMs.includes(base.fsw!.captureMs) ? base.fsw!.captureMs : 50,
          triggerLevel: undefined,
        }
      : undefined;
    if (pluto && !base.iio) throw new Error('Choose a Pluto receiver first');
    if (!this.radio.onSweep) throw new Error('This receiver cannot sweep');
    // The Pluto LO sits 7.5 MHz above each tuning and reaches down to 70 MHz.
    const ranges = sweepRanges(preset).map(([low, high]): [number, number] => [
      pluto ? Math.max(63, low) : low,
      high,
    ]);
    const state: DiscoveryState = {
      phase: 'sweeping',
      ranges,
      occupancy: new Occupancy(),
      emissions: [],
      targets: [],
      results: new Map(),
      confirmed: new Set(),
      swept: 0,
      seconds,
      devices: [],
      profile,
      searches: { wifi5: wifi5Search, nr: nrSearch },
      captured: { kept: 0, dropped: 0 },
    };
    const inventory = new Inventory();
    const publish = () => {
      state.devices = inventory.list();
      this.update({
        ...state,
        results: new Map(state.results),
        confirmed: new Set(state.confirmed),
      });
    };
    // Vendor names arrive from the decoder worker one batch at a time; a
    // failed lookup leaves those devices without a vendor, never stops a scan.
    let lookup: Promise<void> | undefined;
    const lookUpVendors = () => {
      if (lookup || !this.vendors) return lookup;
      const keys = inventory.pendingVendorKeys();
      if (!keys.length) return;
      lookup = this.vendors(keys)
        .then((names) => {
          inventory.applyVendors(keys, names);
          publish();
        })
        .catch(() => inventory.applyVendors(keys, {}))
        .finally(() => {
          lookup = undefined;
        });
      return lookup;
    };
    const front: FrontEnd = sensitive
      ? sensitiveFrontEnd
      : { lna: base.lna, vga: base.vga, amp: base.amp ?? false };
    if (!pluto && !analyzer) state.amp = front.amp;
    const radio: RadioConfig = analyzer
      ? {
          backend: 'fsw',
          fsw: fswSettings,
          lna: base.lna,
          vga: base.vga,
          frequency: ranges[0][0],
          sampleRate: 20,
          decoder: 'none',
          sweep: ranges,
        }
      : pluto
        ? {
            backend: 'pluto',
            lna: base.lna,
            vga: base.vga,
            iio: {
              ...base.iio!,
              gainMode: 'manual',
              gain: sensitive ? plutoSweepGainDb : base.iio!.gain,
            },
            frequency: Math.max(70, ranges[0][0]),
            sampleRate: 20,
            decoder: 'none',
            sweep: ranges,
          }
        : {
            backend: 'hackrf',
            serial: base.serial,
            ...front,
            frequency: ranges[0][0],
            sampleRate: 20,
            decoder: 'none',
            sweep: ranges,
          };
    // Decoder tunings: the HackRF gets per-emission gain; the Pluto its AGC.
    const decoderBase: RadioConfig = analyzer
      ? { ...base, decoder: 'none', fsw: fswSettings }
      : pluto && sensitive
        ? { ...base, iio: { ...base.iio!, gainMode: 'slow_attack' } }
        : base;
    const listen = (frequency: number, extra: Partial<RadioConfig>): RadioConfig =>
      analyzer
        ? {
            backend: 'fsw',
            fsw: fswSettings,
            lna: base.lna,
            vga: base.vga,
            frequency,
            sampleRate: 8,
            ...extra,
          }
        : pluto
          ? {
              backend: 'pluto',
              lna: base.lna,
              vga: base.vga,
              iio: { ...decoderBase.iio! },
              frequency,
              sampleRate: 8,
              ...extra,
            }
          : {
              backend: 'hackrf',
              serial: base.serial,
              ...front,
              frequency,
              sampleRate: 8,
              ...extra,
            };
    let failure: Error | undefined,
      firstFrame = 0,
      detected = 0,
      stale = false;
    // Detection over a full-range map takes tens of milliseconds on the main
    // thread; while sweeping, the live list refreshes at most once a second.
    // The final list is always computed from the complete map.
    const refresh = () => {
      state.emissions = detect(state.occupancy, region);
      detected = Date.now();
      stale = false;
    };
    const started = Date.now();
    const removeSweep = this.radio.onSweep((frame) => {
      if (state.phase !== 'sweeping') return;
      firstFrame ||= Date.now();
      state.occupancy.add(frame);
      stale = true;
      if (Date.now() - detected >= 1000) refresh();
      state.swept = (Date.now() - started) / 1000;
      publish();
    });
    const removeStatus = this.radio.onStatus((status: RadioStatus) => {
      if (state.phase === 'sweeping' && status.state === 'error') {
        failure = new Error(status.message);
        this.wake?.();
      }
    });
    try {
      publish();
      await this.radio.start(radio);
      // Sweep for `seconds`, or until stopped, a receiver error, or no data.
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearInterval(tick);
          resolve();
        };
        const tick = setInterval(() => {
          const elapsed = Date.now() - started;
          // A Pluto retunes per step on the host and opens slower; an FSW
          // frame follows a whole sweep of up to 1,000 MHz.
          if (!firstFrame && elapsed > (analyzer ? 60000 : pluto ? 20000 : 8000))
            failure = new Error(
              `The ${analyzer ? 'FSW' : pluto ? 'Pluto' : 'HackRF'} sweep delivered no data`,
            );
          // A timed sweep covers every band at least once: a Pluto pass over
          // many bands can take longer than the chosen time.
          const covered = state.occupancy.passes >= 1 || elapsed >= seconds * 1000 + 120000;
          if (
            failure ||
            this.cancelled ||
            this.finished ||
            (seconds > 0 && elapsed >= seconds * 1000 && covered)
          )
            finish();
        }, 100);
        this.wake = finish;
      });
    } finally {
      this.wake = undefined;
      removeSweep();
      removeStatus();
      // The final list first: a radio that fails to stop must not leave it
      // up to a second stale. A failed stop ends the sweep as an error.
      if (stale) refresh();
      try {
        await this.radio.stop();
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(String(error));
      }
    }
    if (failure) {
      state.phase = 'error';
      state.error = failure.message;
      publish();
      throw failure;
    }
    state.swept = (Date.now() - started) / 1000;
    if (seconds > 0) state.swept = Math.min(seconds, state.swept);
    if (this.cancelled) {
      state.phase = 'stopped';
      publish();
      return state;
    }
    // Sweep back-off (HackRF, Sensitive): a band whose sweep clipped is swept
    // again lower, a step at a time, until it no longer clips; its levels
    // are raised by the gain difference. Bands that did not clip keep the
    // full sensitivity. Detection's floor is per band, so one band is never
    // a mix of gains.
    if (sensitive && !pluto && !analyzer && !this.cancelled && !this.finished) {
      let gain: FrontEnd = front;
      for (let step = 0; step < maxGainSteps; step++) {
        const clipped = state.occupancy.ranges.filter((r) => rangeClipShare(r) >= sweepClipShare);
        const next = lowered(gain);
        if (!clipped.length || !next || this.cancelled || this.finished) break;
        gain = next;
        const spans: Span[] = clipped.map((r) => {
          const low = Math.round((r.startHz + r.binHz) / 1e6);
          return [low, low + Math.round((r.peak.length * r.binHz) / 1e6)];
        });
        const again = new Occupancy();
        const stopSweep = this.radio.onSweep!((frame) => again.add(frame));
        let error: Error | undefined;
        const stopStatus = this.radio.onStatus((status: RadioStatus) => {
          if (status.state === 'error') error = new Error(status.message);
        });
        try {
          await this.radio.start({ ...radio, ...gain, sweep: spans });
          const began = Date.now();
          // Long enough for several 500 ms frames, so bursts still show.
          while (
            !error &&
            !this.cancelled &&
            !this.finished &&
            Date.now() - began < 8000 &&
            !(again.passes >= 1 && again.frames >= 4 && Date.now() - began >= resweepMs)
          )
            await new Promise((r) => setTimeout(r, 100));
        } finally {
          stopSweep();
          stopStatus();
          try {
            await this.radio.stop();
          } catch (e) {
            error ??= e instanceof Error ? e : new Error(String(e));
          }
        }
        // A failed or empty re-sweep keeps the first sweep's data.
        if (error || !again.frames) break;
        const offset = gainDb(front) - gainDb(gain);
        state.occupancy.ranges = state.occupancy.ranges.map((r) => {
          const redone = again.ranges.find(
            (x) => Math.abs(x.startHz - r.startHz) < 1 && x.peak.length === r.peak.length,
          );
          return redone && clipped.includes(r) ? backedOffRange(redone, offset, gain) : r;
        });
        refresh();
        publish();
      }
    }
    let found = verificationTargets(
      state.emissions,
      decoderBase,
      sensitive && !pluto && !analyzer ? front : undefined,
    );
    const inRange = (mhz: number) => ranges.some(([low, high]) => mhz >= low && mhz <= high);
    const wifiTarget = (
      channel: { band: string; channel: number; frequency: number },
      group: string,
    ): DiscoveryTarget => ({
      id: `wifi@${channel.frequency}`,
      emission: '',
      group,
      dwell: wifiDwell,
      candidate: {
        protocol: 'wifi',
        label: `Wi-Fi ${channel.band} · CH ${channel.channel}`,
        frequency: channel.frequency,
        verifiable: true,
        group,
      },
      config: listen(channel.frequency, { decoder: 'wifi', sampleRate: 20 }),
    });
    // 2.4 GHz Wi-Fi: overlapping channels carry different access points, and
    // busy spectrum shows as a few merged emissions. On real air, tuning one
    // channel per emission heard 4 networks where tuning all 13 heard 10. So
    // once the sweep names any 2.4 GHz Wi-Fi candidate, every channel is
    // tuned, each reporting on its own; an emission's own tuning keeps the
    // gain its level called for and goes first.
    const wifi24 = found.filter(
      (t) => t.candidate.protocol === 'wifi' && t.config.frequency < 2500,
    );
    if (wifi24.length) {
      const at = found.indexOf(wifi24[0]);
      const channels = wifi24Channels(ranges).map((channel) => {
        const group = `wifi24:${channel.channel}`,
          own = wifi24.find((t) => t.config.frequency === channel.frequency),
          target = wifiTarget(channel, group);
        // An emission's own channel still confirms that emission (its
        // candidate's group); only its skip group is the channel's own.
        return own
          ? {
              ...target,
              emission: own.emission,
              config: own.config,
              candidate: { ...target.candidate, group: own.candidate.group },
            }
          : target;
      });
      // The emissions' own channels first, the likeliest answers; then the rest.
      // (in the order the emissions ranked them, nearest channel first)
      const rank = (t: DiscoveryTarget) => {
        const k = wifi24.findIndex((w) => w.config.frequency === t.config.frequency);
        return k < 0 ? wifi24.length : k;
      };
      channels.sort((a, b) => rank(a) - rank(b));
      found = found.filter((t) => !wifi24.includes(t));
      found.splice(at, 0, ...channels);
    }
    // The always-listened channels first: they answer in seconds, while the
    // emissions' candidates may take minutes. GPS, the longest, goes last.
    state.targets = [];
    for (const mhz of advertising)
      if (
        inRange(mhz) &&
        !found.some((t) => t.config.decoder === 'ble' && t.config.frequency === mhz)
      ) {
        const channel = mhz === 2402 ? 37 : mhz === 2426 ? 38 : 39;
        state.targets.push({
          id: `ble@${mhz}`,
          emission: '',
          group: `advertising:${mhz}`,
          dwell: 2,
          candidate: {
            protocol: 'ble',
            label: `BLE · CH ${channel} · advertising`,
            frequency: mhz,
            verifiable: true,
            group: `advertising:${mhz}`,
          },
          config: listen(mhz, { decoder: 'ble', blePhy: '1m', bleAdvertising: true }),
        });
      }
    state.targets.push(...found);
    // GPS needs continuous reception; the FSW receives in bursts.
    if (inRange(gpsL1) && !analyzer)
      state.targets.push({
        id: `gps@${gpsL1}`,
        emission: '',
        group: 'gps:l1',
        dwell: gpsDwell,
        candidate: {
          protocol: 'gps',
          label: 'GPS L1 C/A',
          frequency: gpsL1,
          verifiable: true,
          group: 'gps:l1',
        },
        config: listen(gpsL1, { decoder: 'gps' }),
      });
    // The optional channel searches go last: they need no energy.
    if (wifi5Search)
      for (const channel of wifi5SearchChannels(ranges))
        if (!state.targets.some((t) => t.id === `wifi@${channel.frequency}`))
          state.targets.push(wifiTarget(channel, `wifi5-search:${channel.channel}`));
    // The NR band search: it takes minutes.
    if (nrSearch)
      for (const { band, frequency } of nrBandSearch(
        region ?? 'EU',
        ranges,
        found.filter((t) => t.config.decoder === 'nr').map((t) => t.config.frequency),
      )) {
        const span = nrSearchSpanMHz(frequency);
        state.targets.push({
          id: `nr@${frequency}`,
          emission: '',
          group: `nr-search:${frequency}`,
          dwell: nrBandSearchDwell,
          candidate: {
            protocol: 'nr',
            label: `5G NR ${band} · band search ±${span} MHz`,
            frequency,
            verifiable: true,
            group: `nr-search:${frequency}`,
          },
          config: listen(frequency, { decoder: 'nr', sampleRate: 20 }),
        });
      }
    state.targets = shapeTargets(state.targets, profile);
    if (!verify || !state.targets.length) {
      state.phase = 'complete';
      publish();
      return state;
    }
    state.phase = 'verifying';
    publish();
    const groups = new Map(state.targets.map((t) => [t.id, t.group])),
      emissionGroups = new Map(state.targets.map((t) => [t.id, t.candidate.group]));
    const toPlan = (t: DiscoveryTarget): SurveyTarget => ({
      id: t.id,
      label: t.candidate.label,
      protocol: t.candidate.protocol,
      config: t.config,
      dwell: t.dwell,
      bandwidth: bandwidths[t.candidate.protocol] ?? 2,
      note: t.candidate.note,
      lteBand: t.candidate.lteBand,
    });
    // One pass over a plan. A group confirmed in this pass skips the rest of
    // its tunings; state.confirmed keeps every pass's.
    const listenTo = async (plan: SurveyTarget[], skipConfirmed: boolean, merge = false) => {
      const confirmedNow = new Set<string>(),
        listened = new Set<string>();
      const before = merge ? new Map(state.results) : undefined;
      const survey = new Survey(
        this.radio,
        (row) => {
          state.results.set(row.id, before ? mergeRow(before.get(row.id), row) : row);
          listened.add(row.id);
          if (confirms(row)) {
            const group = groups.get(row.id) ?? row.id;
            confirmedNow.add(group);
            state.confirmed.add(group);
            state.confirmed.add(emissionGroups.get(row.id) ?? group);
          }
          publish();
          void lookUpVendors();
        },
        (packet, level) => {
          inventory.add(packet, level);
          if (
            this.packets.length < capturedFrameCap &&
            this.capturedBytes + packet.bytes.length <= capturedByteCap
          ) {
            this.packets.push(packet);
            this.capturedBytes += packet.bytes.length;
          } else state.captured!.dropped++;
          state.captured!.kept = this.packets.length;
        },
      );
      this.survey = survey;
      try {
        await survey.run(
          plan,
          skipConfirmed ? (target) => confirmedNow.has(groups.get(target.id)!) : undefined,
        );
      } finally {
        this.survey = undefined;
      }
      return listened;
    };
    // The slow AGC (HackRF, automatic gain only): see agc.ts.
    const agc = sensitive && !pluto && !analyzer;
    const gains = new Map<string, FrontEnd>();
    const baseId = (id: string) => id.replace(/~again$/, '');
    const withGain = (p: SurveyTarget): SurveyTarget => {
      const g = gains.get(baseId(p.id));
      return g ? { ...p, config: { ...p.config, ...g } } : p;
    };
    // After a listen, each overloaded tuning is listened to again one step
    // lower (into the same row), up to maxGainSteps.
    const settle = async (plan: SurveyTarget[], listened: Set<string>) => {
      if (!agc) return;
      let current = listened;
      for (let step = 0; step < maxGainSteps; step++) {
        if (this.cancelled || (this.watching && this.finished)) return;
        const retry: SurveyTarget[] = [];
        for (const p of plan) {
          if (!current.has(p.id)) continue;
          const row = state.results.get(p.id);
          if (!row || row.state !== 'complete' || !overloaded(row)) continue;
          const next = lowered(frontOf(row.config));
          if (!next) continue;
          gains.set(baseId(p.id), next);
          retry.push({ ...p, config: { ...p.config, ...next } });
        }
        if (!retry.length) return;
        const steps = new Map(
          retry.map((p) => [p.id, (state.results.get(p.id)?.gainSteps ?? 0) + 1]),
        );
        current = await listenTo(retry, false, true);
        for (const [id, n] of steps) {
          const row = state.results.get(id);
          if (row) state.results.set(id, { ...row, gainSteps: n });
        }
        publish();
      }
    };
    const plan = state.targets.map(toPlan);
    const ceilings = new Map(plan.map((p) => [p.id, frontOf(p.config)]));
    try {
      await settle(plan, await listenTo(plan, true));
      // Thorough: listen again, as long, wherever a burst-heard protocol was
      // heard: more clients, scan responses and names.
      if (profile === 'thorough' && !this.cancelled) {
        const again = state.targets
          .filter(
            (t) => scalable.has(t.candidate.protocol) && (state.results.get(t.id)?.valid ?? 0) > 0,
          )
          .map((t) => ({
            ...toPlan(t),
            id: `${t.id}~again`,
            label: `${t.candidate.label} · second listen`,
          }));
        for (const p of again) groups.set(p.id, `${groups.get(p.id.replace(/~again$/, ''))}~again`);
        if (again.length) {
          const tuned = again.map(withGain);
          await settle(tuned, await listenTo(tuned, false));
        }
      }
      // Watch: the same tunings again, pass after pass, until stopped or
      // finished. Each pass listens to every tuning.
      if (profile === 'watch') {
        this.finished = false;
        this.watching = true;
        state.pass = 1;
        while (!this.cancelled && !this.finished) {
          state.pass++;
          publish();
          const began = Date.now();
          // A lowered tuning that has stayed quiet since steps back up.
          if (agc)
            for (const [id, g] of gains) {
              const row = state.results.get(id),
                ceiling = ceilings.get(id);
              const up = row && ceiling && quiet(row) ? raised(g, ceiling) : null;
              if (up) gains.set(id, up);
            }
          const tuned = plan.map(withGain);
          await settle(tuned, await listenTo(tuned, true, true));
          // A pass that ends at once (nothing would tune) must not spin.
          if (Date.now() - began < 1000) await new Promise((r) => setTimeout(r, 1000));
        }
      }
    } catch (error) {
      state.phase = 'error';
      state.error = (error as Error).message;
      publish();
      throw error;
    } finally {
      this.watching = false;
    }
    // Name the last devices' vendors before the final report (bounded).
    for (let i = 0; i < 3; i++) {
      const pending = lookUpVendors();
      if (!pending) break;
      await Promise.race([pending, new Promise((r) => setTimeout(r, 5000))]);
    }
    state.phase = this.cancelled ? 'stopped' : 'complete';
    publish();
    return state;
  }
}
