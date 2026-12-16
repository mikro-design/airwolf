// Pure receiver derivations shared by the Live analysis sidebar, the agent
// control handler and the receiver lifecycle. No React state lives here.
import { customProblem, type CustomSettings } from './custom-format';
import { parseBleConnection } from './ble-connection';
import { receiverPreset, receiverPresets, type ReceiverPreset } from './receiver';
import { RFID_MAX_MHZ, RFID_MIN_MHZ } from './rfid';
import type { BlePhy, EsbRate, LoraSettings, Protocol, RadioConfig } from './types';
import { UWB_SAMPLE_RATE } from './uwb';
import { lteBands, lteEarfcn, wifiChannels, type ChannelGuide } from './wideband';

export type Backend = 'hackrf' | 'pluto' | 'fsw';
export type SourceMode = 'demo' | 'live' | 'import';

// Two receiver configurations are the same receiver when their set fields
// match: an absent option and a false flag both mean off. On a primary
// advertising channel the native BLE receiver is always in advertising mode,
// so an explicit bleAdvertising flag changes nothing.
export function receiverKey(config: RadioConfig) {
  const primary = config.decoder === 'ble' && [2402, 2426, 2480].includes(config.frequency);
  const effective = { ...config, bleAdvertising: primary ? undefined : config.bleAdvertising };
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(effective)
        .filter(([, value]) => value !== undefined && value !== false)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}

/** The demo generator's protocol at a preset, or undefined when it has no synthetic frames. */
export function demoDecoder(preset: ReceiverPreset | undefined): Protocol | undefined {
  return preset?.decoder === 'none' ||
    preset?.decoder === 'wifi' ||
    preset?.decoder === 'gps' ||
    preset?.decoder === 'esb' ||
    preset?.decoder === 'dsrc'
    ? undefined
    : preset?.decoder;
}

/** Every profile sets its own sample rate so one protocol's choice never carries into the next. */
export function profileSampleRate(profileId: string, following: boolean) {
  // BLE and the narrowband protocols use 8 MS/s: on air (2026-11-22, DK
  // sending numbered BLE 1M frames to a HackRF, one hour per rate) 16 MS/s
  // lost 2.6x as many frames as 8 MS/s through twice as many USB overruns,
  // used ~65% more CPU and was slightly less sensitive; 20 MS/s adds bit
  // errors in the samples. BLE following keeps 20 MS/s for its shorter USB
  // delivery interval (it caught more events than 16 MS/s).
  return profileId === 'uwb'
    ? UWB_SAMPLE_RATE
    : profileId === 'wifi' || profileId === 'dsrc' || profileId === 'nr' || following
      ? 20
      : 8;
}

export function channelGuide(
  profileId: string,
  frequency: number,
  lte: { band: number; uplink: boolean; bandwidth: number },
  loraBandwidth: number,
): ChannelGuide | undefined {
  if (profileId === 'gps' && frequency === 1575.42)
    return {
      label: 'GPS L1 C/A · first nulls',
      spacingMHz: 2.046,
      deviationKHz: null,
      bandwidth: true,
    };
  if (profileId === 'lora' && frequency >= 137 && frequency <= 2500)
    return {
      label: 'LoRa CSS',
      spacingMHz: loraBandwidth / 1e6,
      deviationKHz: null,
      bandwidth: true,
    };
  if (profileId === 'wifi') {
    const channel = wifiChannels.find((p) => p.frequency === frequency);
    return channel
      ? {
          label: `Wi-Fi ${channel.band} CH ${channel.channel}`,
          spacingMHz: channel.bandwidth,
          deviationKHz: null,
          bandwidth: true,
        }
      : undefined;
  }
  if (profileId === 'lte') {
    const band = lteBands.find((p) => p.band === lte.band)!;
    const range = lte.uplink && band.uplink ? band.uplink : band.downlink;
    const n = lteEarfcn(range, frequency);
    if (n === null) return undefined;
    return {
      label: `LTE B${band.band} ${band.duplex === 'TDD' ? 'TDD' : lte.uplink ? 'UL' : 'DL'}${n !== null ? ` · EARFCN ${n}` : ''}`,
      spacingMHz: lte.bandwidth,
      deviationKHz: null,
      bandwidth: true,
    };
  }
}

/** ESB: an empty address is promiscuous (CRC-16 only); a malformed one turns decoding off. */
export function esbReceiverSettings(
  address: string | null | undefined,
  rate: EsbRate,
  crc: 1 | 2,
): RadioConfig['esb'] {
  return address === null ? undefined : address ? { rate, address, crc } : { rate, crc: 2 };
}

/** The sidebar's receiver choices, before derivation. */
export interface ReceiverChoices {
  profileId: string;
  frequency: number;
  sampleRate: number;
  backend: Backend;
  mode: SourceMode;
  lteUplink: boolean;
  customFormat: CustomSettings;
  esbSettings: RadioConfig['esb'];
  widebandGuide: ChannelGuide | undefined;
  blePhy: BlePhy;
  blePrimaryPhy: BlePhy;
  bleAuxiliary: boolean;
  bleDiscover: boolean;
  bleAddress: string;
  bleInit: string;
  bleFollow: boolean;
  bleAuxFollow: boolean;
  blePeriodicFollow: boolean;
  malformedFrames: boolean;
}

/** Which native receiver the choices select, and its BLE and conformance flags. */
export function deriveReceiver(c: ReceiverChoices) {
  const presets = receiverPresets(c.profileId);
  const preset = receiverPreset(c.profileId, c.frequency);
  const channel = preset?.channel;
  const hasParser =
    c.profileId === 'lora' ||
    c.profileId === 'lte' ||
    c.profileId === 'nr' ||
    c.profileId === 'nbiot' ||
    c.profileId === 'rfid' ||
    c.profileId === 'custom' ||
    presets.some((p) => p.decoder !== 'none');
  const bleDataChannel = c.profileId === 'ble' && channel !== undefined && channel < 37;
  const connection =
    bleDataChannel && !c.bleAuxiliary && !c.bleDiscover
      ? parseBleConnection(c.bleAddress, c.bleInit)
      : null;
  const bleAdvertising =
    c.profileId === 'ble' &&
    bleDataChannel &&
    ((c.bleAuxiliary && !c.bleDiscover) || (c.bleDiscover && c.blePhy === 'coded'))
      ? true
      : undefined;
  // Connection discovery: LE 1M/2M only (LE Coded falls back to advertising).
  const bleDiscover =
    c.profileId === 'ble' && bleDataChannel && c.bleDiscover && c.blePhy !== 'coded'
      ? true
      : undefined;
  const { sampleRate, frequency, esbSettings } = c;
  const decoder: Protocol | 'none' =
    connection || bleAdvertising || bleDiscover
      ? 'ble'
      : c.profileId === 'custom'
        ? customProblem(c.customFormat, sampleRate) || frequency < 1 || frequency > 6000
          ? 'none'
          : 'custom'
        : c.profileId === 'lora' && c.widebandGuide
          ? 'lora'
          : c.profileId === 'lte' && !c.lteUplink && c.widebandGuide
            ? 'lte'
            : c.profileId === 'nr'
              ? (sampleRate === 16 || sampleRate === 20) && frequency >= 400 && frequency <= 6000
                ? 'nr'
                : 'none'
              : c.profileId === 'nbiot'
                ? frequency >= 450 && frequency <= 2690
                  ? 'nbiot'
                  : 'none'
                : c.profileId === 'rfid'
                  ? frequency >= RFID_MIN_MHZ && frequency <= RFID_MAX_MHZ
                    ? 'rfid'
                    : 'none'
                  : (preset?.decoder === 'uwb' && sampleRate !== UWB_SAMPLE_RATE) ||
                      (preset?.decoder === 'wifi' && sampleRate !== 20) ||
                      (preset?.decoder === 'esb' && !esbSettings) ||
                      (preset?.decoder === 'dsrc' &&
                        (sampleRate === 8 || (preset.channel === 0 && sampleRate !== 20)))
                    ? 'none'
                    : (preset?.decoder ?? 'none');
  const blePhy = decoder === 'ble' ? (bleDataChannel ? c.blePhy : c.blePrimaryPhy) : undefined;
  const bleFollow =
    c.backend === 'hackrf' &&
    c.bleFollow &&
    decoder === 'ble' &&
    !bleDataChannel &&
    blePhy === '1m';
  const bleAuxFollow =
    c.backend === 'hackrf' &&
    (c.bleAuxFollow || c.blePeriodicFollow) &&
    !bleFollow &&
    decoder === 'ble' &&
    !bleDataChannel &&
    blePhy !== '2m';
  const blePeriodicFollow = c.blePeriodicFollow && bleAuxFollow;
  // Opt-in, off by default: the native receiver also publishes checksum-valid
  // frames whose header breaks a format rule, flagged. Not while following.
  const malformedCapable =
    ['ble', '15p4', 'zigbee'].includes(decoder) &&
    !bleFollow &&
    !bleAuxFollow &&
    !blePeriodicFollow;
  const malformedFrames = c.malformedFrames && malformedCapable ? true : undefined;
  const maskUnavailable =
    c.mode !== 'live'
      ? 'The mask trigger records from live reception'
      : bleFollow || bleAuxFollow || blePeriodicFollow
        ? 'The mask trigger needs fixed tuning: turn off following'
        : undefined;
  return {
    presets,
    preset,
    channel,
    hasParser,
    bleDataChannel,
    connection,
    decoder,
    /** The receiver's BLE flags as sent in RadioConfig. */
    ble: {
      accessAddress: connection?.bleAccessAddress,
      crcInit: connection?.bleCrcInit,
      phy: blePhy,
      advertising: bleAdvertising,
      discover: bleDiscover,
      follow: bleFollow,
      auxFollow: bleAuxFollow,
      periodicFollow: blePeriodicFollow,
    },
    malformedCapable,
    malformedFrames,
    maskUnavailable,
    demoProtocol: demoDecoder(preset),
  };
}

export type DerivedReceiver = ReturnType<typeof deriveReceiver>;

/** Receiver settings that do not affect which decoder runs. */
export interface ReceiverHardware {
  lna: number;
  vga: number;
  amp: boolean;
  antennaPower: boolean;
  deviceSerial: string;
  iio: NonNullable<RadioConfig['iio']>;
  fsw: NonNullable<RadioConfig['fsw']>;
  uwb: { captureMs: number; triggerLevel: number };
  lora: LoraSettings;
  custom: CustomSettings;
}

/** The exact RadioConfig the receiver, IQ recorder and Discovery start with. */
export function buildRadioConfig(
  c: { frequency: number; sampleRate: number; backend: Backend; esbSettings: RadioConfig['esb'] },
  hw: ReceiverHardware,
  r: Pick<DerivedReceiver, 'decoder' | 'ble' | 'malformedFrames'>,
  armedMask: RadioConfig['mask'] | undefined,
): RadioConfig {
  const { backend, frequency, sampleRate } = c;
  const { decoder } = r;
  return {
    ...(armedMask ? { mask: armedMask } : {}),
    frequency,
    sampleRate,
    lna: hw.lna,
    vga: hw.vga,
    ...(backend === 'hackrf' && hw.amp ? { amp: hw.amp } : {}),
    ...(backend === 'hackrf' && hw.antennaPower ? { antennaPower: hw.antennaPower } : {}),
    decoder,
    lora: decoder === 'lora' ? hw.lora : undefined,
    esb: decoder === 'esb' ? c.esbSettings : undefined,
    custom: decoder === 'custom' ? hw.custom : undefined,
    bleAccessAddress: r.ble.accessAddress,
    bleCrcInit: r.ble.crcInit,
    blePhy: r.ble.phy,
    bleAdvertising: r.ble.advertising,
    bleDiscover: r.ble.discover,
    bleFollow: r.ble.follow,
    bleAuxFollow: r.ble.auxFollow,
    blePeriodicFollow: r.ble.periodicFollow,
    malformedFrames: r.malformedFrames,
    serial: backend === 'hackrf' ? hw.deviceSerial || undefined : undefined,
    backend,
    iio: backend === 'pluto' ? hw.iio : undefined,
    fsw: backend !== 'fsw' ? undefined : decoder === 'uwb' ? { ...hw.fsw, ...hw.uwb } : hw.fsw,
  };
}
