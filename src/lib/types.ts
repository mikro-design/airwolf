export interface WifiHt {
  mcs: number;
  guardNs: 400 | 800;
  coding: 'bcc' | 'ldpc';
  format: 'mixed' | 'greenfield';
  stbc: 0 | 1;
  extensionStreams: number;
  /** Received HT-SIG length and OFDM symbol count; absent when read from a capture file. */
  psduLength?: number;
  symbols?: number;
  aggregateOffset?: number;
}
export type Protocol =
  | 'zigbee'
  | '15p4'
  | 'ble'
  | 'enocean'
  | 'enocean2'
  | 'wifi'
  | 'lte'
  | 'nr'
  | 'nbiot'
  | 'lora'
  | 'gps'
  | 'esb'
  | 'dsrc'
  | 'rfid'
  | 'custom'
  | 'uwb';
export type BlePhy = '1m' | '2m' | 'coded';
/** IEEE 802.15.4 HRP UWB PHY details reported by the native receiver. */
export interface UwbInfo {
  code: number;
  prfMhz: number;
  rateKbps: number;
  phrRateKbps: number;
  /** 802.15.4z SFD selector "0"–"4" ("0" is the 802.15.4a short SFD) or "long". */
  sfd: string;
  sts: boolean;
  ranging: boolean;
  fcsBits: 16 | 32;
  preambleSymbols: number;
  preambleField: number;
  rsCorrections: number;
  phrCorrected: boolean;
  cfoHz: number;
  /** Sample (fractional) of the first chip after the SFD, strongest path. */
  rmarkerSample: number;
}
export type ReceivedBlePhy = '1m' | '2m' | 'coded-s2' | 'coded-s8';
export type BleDirection = 'central-to-peripheral' | 'peripheral-to-central';
export type EsbRate = '250k' | '1m' | '2m';
/** CEN DSRC link: roadside unit → on-board unit, or on-board unit backscatter. */
export type DsrcLink = 'downlink' | 'uplink';
/** Nordic Enhanced ShockBurst receive settings. */
export interface EsbSettings {
  rate: EsbRate;
  /** 3–5 bytes as hex, on-air byte order. Absent: promiscuous (CRC-16 only). */
  address?: string;
  /** CRC length in bytes; CRC-8 requires an address. */
  crc: 1 | 2;
}
export type LteChannel = 'bcch-bch' | 'bcch-dl-sch' | 'pcch';
/** NB-IoT anchor-carrier broadcast: MIB-NB on the NPBCH, SIB1-NB on the NPDSCH. */
export type NbiotChannel = 'bcch-bch' | 'bcch-dl-sch';
export type NbiotMode = 'inband-same-pci' | 'inband-different-pci' | 'guardband' | 'standalone';
/** NB-IoT broadcast from the native receiver; NPBCH or NPDSCH CRC verified. */
export interface NbiotFields {
  nbiotChannel?: NbiotChannel;
  /** Narrowband physical cell ID (NCellID), 0–503. */
  nbiotCell?: number;
  nbiotSfn?: number;
  nbiotSubframe?: number;
  nbiotPorts?: 1 | 2;
  nbiotMode?: NbiotMode;
  /** Subframes combined to decode: NPBCH repetitions, or SIB1-NB repetitions × 8. */
  nbiotCombinedSubframes?: number;
  /** Carrier offset from the tuned frequency, Hz. */
  nbiotCfoHz?: number;
  /** NRS SNR and RSRQ (dB) and RSRP (dB re full-scale input, gain dependent). */
  nbiotSnrDb?: number;
  nbiotRsrpDb?: number;
  nbiotRsrqDb?: number;
  /** Carrier search (RadioConfig.nbiotSearch): the cell's carrier minus the
   * tuned frequency, Hz, on the search's 5 kHz grid. */
  nbiotCarrierOffsetHz?: number;
}
/** UHF RFID (EPC Gen2) link: a reader command or a tag's backscatter reply. */
export type RfidLink = 'reader' | 'tag';
export type RfidEncoding = 'FM0' | 'Miller-2' | 'Miller-4' | 'Miller-8';
export interface RfidFields {
  rfidLink?: RfidLink;
  /** Command name (Query, ACK, Read, "0xD5" for an unnamed code) or reply kind
   * (RN16, EPC, Handle, Data, Error). */
  rfidKind?: string;
  /** Bits in the frame; bytes hold them MSB first, zero-padded. */
  rfidBits?: number;
  /** Reader PIE timing, microseconds. TRcal only before a Query. */
  rfidTariUs?: number;
  rfidRtcalUs?: number;
  rfidTrcalUs?: number;
  /** Tag: measured backscatter link frequency, encoding and pilot tone. */
  rfidBlfHz?: number;
  rfidEncoding?: RfidEncoding;
  rfidPilot?: boolean;
  /** RN16: the reader's next ACK repeated it. */
  rfidEchoed?: boolean;
}
export interface LteReceiveContext {
  pci: number;
  prb: number;
  ports: number;
  tdd: boolean;
  extendedCp: boolean;
  phichExtended: boolean;
  phichResources: number;
  cfoHz: number;
}
/** A 5G NR cell's SS/PBCH block, as searched: replay finds exactly this block. */
export interface NrReceiveContext {
  pci: number;
  scsKhz: 15 | 30;
  /** Sync-raster SSB centre, Hz at the receiver's nominal tuning. */
  ssbFrequencyHz: number;
  /** Receiver frequency error the search removed. */
  cfoHz: number;
}
export interface LoraSettings {
  bandwidth: 125000 | 250000 | 500000;
  spreadingFactor: 0 | 7 | 8 | 9 | 10 | 11 | 12;
  syncWord: 0x12 | 0x34 | 0x2b;
  inverted: boolean;
  macVersion: 'unknown' | '1.0' | '1.1';
  /** LoRaWAN Class B beacon reception: implicit header, CR 4/5, SF8-12. */
  beacon?: boolean;
}
export interface LoraMetadata extends Omit<LoraSettings, 'spreadingFactor' | 'beacon'> {
  spreadingFactor: 7 | 8 | 9 | 10 | 11 | 12;
  codingRate: 1 | 2 | 3 | 4;
  crcPresent: boolean;
  crcReceived?: number;
  crcCalculated?: number;
  headerValid?: boolean;
  /** Received without a PHY header (Class B beacon mode); no PHY CRC. */
  implicitHeader?: true;
}
export type Layer = 'mac' | 'network' | 'application' | 'payload' | 'check';
export interface Field {
  id: string;
  name: string;
  value: string;
  offset: number;
  length: number;
  layer: Layer;
  filter?: string;
  mapped?: boolean;
  provenance?: 'captured' | 'decrypted' | 'reassembled' | 'generated' | 'derived';
  children?: Field[];
  text?: { value: string; offset: number; length: number; inferred: boolean }[];
}
export interface GpsMetadata {
  gpsPrn?: number;
  gpsSubframe?: number;
  gpsTow?: number;
  gpsCn0?: number;
  gpsDopplerHz?: number;
  gpsNavFirstSample?: number;
  gpsNavEndSample?: number;
}
export interface GpsSatellite {
  prn: number;
  acquiring: boolean;
  tracking: boolean;
  bitSync: boolean;
  frameSync: boolean;
  cn0: number;
  dopplerHz: number;
  lockSeconds: number;
  frames: number;
  parityFailures: number;
}
export interface Frame extends GpsMetadata, NbiotFields, RfidFields {
  id: number;
  time: number;
  protocol: Protocol;
  channel: number | null;
  frequency: number | null;
  rssi: number | null;
  bytes: number[];
  fields: Field[];
  source: string;
  destination: string;
  type: string;
  summary: string;
  hasFcs: boolean;
  integrity: 'valid' | 'invalid' | 'unchecked';
  checksum?: { received: string; calculated: string; algorithm: string };
  warnings: string[];
  origin: 'demo' | 'import' | 'live';
  iqRef?: string;
  firstSample?: number;
  endSample?: number;
  crcInit?: number;
  phy?: ReceivedBlePhy;
  /** CRC init recovered from the connection's own traffic (connection discovery). */
  bleDiscovered?: boolean;
  bleDirection?: BleDirection;
  bleRole?: 'periodic-advertising';
  /** Opt-in reception: the checksum holds but the header breaks a format rule. */
  malformed?: string;
  periodicEvent?: number;
  bleCteUs?: number;
  bleCteComplete?: boolean;
  /** Custom GFSK formats: the receive settings this frame was read with. */
  customFormat?: import('./custom-format').CustomSettings;
  /** Custom GFSK formats: sync word bits that differed (allowed by the settings). */
  customSyncErrors?: number;
  captureContext?: 'matched-observation';
  bleAuxType?: 'aux-adv' | 'aux-chain' | 'aux-sync' | 'aux-scan-response';
  captureIntegrity?: 'valid' | 'invalid' | 'unchecked';
  captureMic?: 'valid' | 'invalid' | 'unchecked';
  lora?: LoraMetadata;
  loraReplayEndSample?: number;
  esbRate?: EsbRate;
  dsrcLink?: DsrcLink;
  dsrcSubcarrierHz?: number;
  esbAddressWidth?: number;
  esbCrcBytes?: number;
  wifiRateMbps?: number;
  wifiPhy?: 'ofdm' | 'dsss' | 'cck' | 'ht';
  wifiHt?: WifiHt;
  uwb?: UwbInfo;
  /** IEEE 802.15.4 with the 4-octet CRC-32 FCS, known without UwbInfo (an imported capture). */
  fcs32?: boolean;
  wifiPreamble?: 'long' | 'short';
  ltePci?: number;
  ltePrb?: number;
  ltePorts?: number;
  lteSfn?: number;
  lteTdd?: boolean;
  lteChannel?: LteChannel;
  lteRnti?: 65534 | 65535;
  lteSubframe?: number;
  lteMcs?: number;
  lteRv?: number;
  /** Cell reference-signal SNR and RSRQ (dB) and RSRP (one reference element,
   * dB re full-scale input: uncalibrated, gain dependent) of the subframe
   * that decoded. MIB: central 6 PRB; SI and paging: whole cell. */
  lteSnrDb?: number;
  lteRsrpDb?: number;
  lteRsrqDb?: number;
  lteContext?: LteReceiveContext;
  lteTransportFirstSample?: number;
  lteTransportEndSample?: number;
  /** 5G NR MIB (BCCH-BCH) from one SS/PBCH block; PBCH CRC verified. */
  nrChannel?: 'bcch-bch';
  nrPci?: number;
  nrSfn?: number;
  nrHalfFrame?: boolean;
  nrSsbIndex?: number;
  nrScsKhz?: 15 | 30;
  nrKSsb?: number;
  nrSsbFrequencyHz?: number;
  /** PSS/SSS SNR (dB) and RSRP (dB re full-scale input, gain dependent). */
  nrSnrDb?: number;
  nrRsrpDb?: number;
  nrContext?: NrReceiveContext;
  fecErrors?: number;
  deviceSerial?: string;
  captureEpoch?: number;
  timeUncertaintyUs?: number;
  connectionEvent?: number;
  dissection?: Dissection;
}
export interface ZigbeeAuthentication {
  layer: 'nwk' | 'aps';
  status:
    | 'authenticated'
    | 'key-unavailable'
    | 'no-matching-key'
    | 'authentication-failed'
    | 'source-unavailable'
    | 'unauthenticated'
    | 'truncated';
  securityLevel: number;
  keyId?: number;
}
export interface ZigbeeKeyInput {
  label: string;
  kind: 'network' | 'link';
  /** Exactly one of key or (link keys only) installCode, in hex. */
  key?: string;
  installCode?: string;
  panId?: number;
  sourceEui64?: string;
  keySequence?: number;
}
export interface ZigbeeKeyState {
  keys: { id: number; label: string }[];
  securityLevel: number;
  revision: number;
  storage: 'os-protected' | 'session-only';
  notice: string;
}
export interface ZigbeeKeyBridge {
  list(): Promise<ZigbeeKeyState>;
  add(entry: ZigbeeKeyInput): Promise<ZigbeeKeyState>;
  remove(id: number): Promise<ZigbeeKeyState>;
  setLevel(level: number): Promise<ZigbeeKeyState>;
}
export type LoRaWanKeyInput =
  | { label: string; kind: 'root'; devEui: string; appKey: string }
  | { label: string; kind: 'session'; devAddr: string; nwkSKey: string; appSKey: string };
export interface LoRaWanKeyState {
  keys: (
    | { id: number; label: string; kind: 'root'; devEui: string }
    | { id: number; label: string; kind: 'session'; devAddr: string }
  )[];
  revision: number;
  storage: 'os-protected' | 'session-only';
  notice: string;
}
export interface LoRaWanKeyBridge {
  list(): Promise<LoRaWanKeyState>;
  add(entry: LoRaWanKeyInput): Promise<LoRaWanKeyState>;
  remove(id: number): Promise<LoRaWanKeyState>;
}
export interface Dissection {
  security?: ZigbeeAuthentication[];
  fields: Field[];
  protocols: string[];
  warnings: string[];
  summary: string;
  integrity?: Frame['integrity'];
}
export interface DissectorBridge {
  info(): Promise<{ available: boolean; details: string }>;
  decode(request: { frames: DissectorFrame[]; selected: number }): Promise<Dissection>;
  stop(): Promise<void>;
  /** Vendor names by key ("m:" + MAC hex, "b:" + Bluetooth company hex); unknown keys absent. */
  vendors?(keys: string[]): Promise<Record<string, string>>;
}
// Bytes cross IPC as Uint8Array: structured-cloning plain number arrays of a
// 10,000-frame context cost ~160 ms per selection, a Uint8Array ~10 ms.
export type DissectorFrame = { bytes: Uint8Array | number[] } & Pick<
  Frame,
  | 'protocol'
  | 'hasFcs'
  | 'time'
  | 'channel'
  | 'frequency'
  | 'phy'
  | 'bleDirection'
  | 'bleAuxType'
  | 'bleRole'
  | 'periodicEvent'
  | 'timeUncertaintyUs'
  | 'crcInit'
  | 'connectionEvent'
  | 'captureEpoch'
  | 'deviceSerial'
  | 'gpsPrn'
  | 'lteChannel'
  | 'nbiotChannel'
  | 'lora'
>;
export interface RadioDeviceInfo {
  iioDevices?: { uri: string; description: string }[];
  iio?: {
    uri: string;
    channels: number;
    adcBits: number;
    /** Finds this Pluto again after it is plugged back in. */
    serial?: string;
    frequencyRange: string;
    sampleRateRange: string;
    gainRange: string;
    bandwidthRange: string;
  };
  available: boolean;
  details: string;
  serials?: string[];
  fsw?: { host: string; serial: string; frequencyRange: string };
}
export interface RadioConfig {
  backend?: 'hackrf' | 'pluto' | 'fsw';
  /**
   * Frequency-mask trigger: [Hz, display dBFS] points in increasing frequency.
   * Every spectrum window above the mask records IQ from preMs before it to
   * postMs after it into a take.
   */
  mask?: { points: [number, number][]; preMs: number; postMs: number };
  iio?: {
    uri: string;
    channel: number;
    gain: number;
    gainMode: 'manual' | 'slow_attack' | 'fast_attack';
    bandwidth: number;
    adcBits: number;
    /** The Pluto's serial number: reception resumes on it when it is plugged back in. */
    serial?: string;
  };
  /** R&S FSW over LAN: 0 dBFS is the reference level; each capture is continuous. */
  fsw?: {
    host: string;
    referenceLevel: number;
    /** 20, 50, 200 or 1000 ms; UWB: 0.25, 1 or 5 ms. */
    captureMs: number;
    /** IF power trigger level (dBm) for UWB captures. */
    triggerLevel?: number;
  };
  gpsContext?: { prn: number; dopplerHz: number };
  serial?: string;
  frequency: number;
  sampleRate: number;
  lna: number;
  vga: number;
  /** HackRF front-end RF amplifier (+14 dB). */
  amp?: boolean;
  /** HackRF 3.3 V antenna-port power for active antennas. */
  antennaPower?: boolean;
  decoder?: Protocol | 'none';
  bleAccessAddress?: number;
  bleCrcInit?: number;
  blePhy?: BlePhy;
  bleFollow?: boolean;
  bleAuxFollow?: boolean;
  blePeriodicFollow?: boolean;
  bleRole?: 'periodic-advertising';
  /** Opt-in: publish checksum-valid frames that break a format rule, flagged. */
  malformedFrames?: boolean;
  bleAdvertising?: boolean;
  /** Data channel: find connections (access address and CRC init) from their traffic. */
  bleDiscover?: boolean;
  /** NB-IoT: search the whole tuning for anchor carriers; `frequency` is
   * then the tuning, and each row carries its own carrier's frequency. */
  nbiotSearch?: boolean;
  lteContext?: LteReceiveContext;
  nrContext?: NrReceiveContext;
  lora?: LoraSettings;
  esb?: EsbSettings;
  /** User-defined GFSK frame format (decoder 'custom'). */
  custom?: import('./custom-format').CustomSettings;
  /** Wideband power sweep instead of reception: [startMHz, stopMHz] ranges. */
  sweep?: [number, number][];
}
/** One 500 ms accumulation of a wideband sweep (HackRF firmware or Pluto stepped). */
export interface SweepFrame {
  time: number;
  passes: number;
  blocks: number;
  rejectedBlocks: number;
  binHz: number;
  lnaGain: number;
  vgaGain: number;
  /** Pluto (stepped) sweeps: AD936x manual gain; lnaGain/vgaGain are 0. */
  gainDb?: number;
  /** FSW (analyzer) sweeps: 0 dBFS is this level; levels are per rbwHz. */
  referenceLevelDbm?: number;
  rbwHz?: number;
  deviceSerial?: string;
  /** peak and mean: base64, one byte per bin, dB = q/2 - 127.5, q = 0 not measured. */
  ranges: { startHz: number; stopHz: number; bins: number; peak: string; mean: string }[];
}
export interface SpectrumData {
  adcBits?: number;
  /** Pluto: 'checked' when its receive-overflow flag is read for every block. */
  transportContinuity?: 'unverified' | 'checked';
  /** Pluto receive overflows: samples lost on the device before USB (each a gap in sourceGapSamples). */
  deviceOverflows?: number;
  gpsSatellites?: GpsSatellite[];
  blePhy?: BlePhy;
  deviceSerial?: string;
  frequencyHz: number;
  centerFrequencyHz?: number;
  sampleRateHz: number;
  bins: number[];
  meanBins?: number[];
  time: number;
  samples: number;
  spectrumWindows?: number;
  spectrumHopSamples?: number;
  firstSample: number;
  endSample: number;
  queueDroppedSamples: number;
  /** HackRF M0 overruns: samples lost on the device, count and position unknown. */
  deviceShortfalls?: number;
  /** HackRF: samples so far with I or Q at the 8-bit rails (the gain is too high). */
  clippedSamples?: number;
  /** Samples on the timeline never received: the FSW's time between captures, a Pluto's overflows (estimated). */
  sourceGapSamples?: number;
  displaySkipped: number;
  packetQueueDrops: number;
  decoder: Protocol | 'none';
  decodedFrames: number;
  syncCandidates: number;
  crcFailures: number;
  lteMibCandidates?: number;
  lteSiFrames?: number;
  ltePagingFrames?: number;
  lteSiAttempts?: number;
  lteSiCrcFailures?: number;
  lteSiInvalidBlocks?: number;
  lteSiQueueDrops?: number;
  lteBandwidthLimited?: boolean;
  lteRequiredSampleRateHz?: number;
  /** 5G NR: SS/PBCH block searches; CRC-passing blocks no second block
   * confirmed; live samples not searched while the search was busy. */
  nrSearches?: number;
  nrUnconfirmed?: number;
  nrSkippedSamples?: number;
  /** NB-IoT: NPSS detections, cells whose NSSS confirmed them, MIB-NB blocks
   * a second block did not confirm, SIB1-NB CRC failures, and lost cells. */
  nbiotSyncs?: number;
  nbiotCells?: number;
  nbiotUnconfirmed?: number;
  nbiotSib1CrcFailures?: number;
  nbiotLost?: number;
  /** Carrier search: scans finished and anchor carriers found. */
  nbiotScans?: number;
  nbiotCarriers?: number;
  /** Valid OFDM headers of modes not demodulated: VHT, HE, HT40, multi-stream HT, NDP. */
  wifiUnsupportedFrames?: number;
  /** OFDM receptions whose payload never decoded (SERVICE/tail or FEC failure). */
  wifiUndecodedFrames?: number;
}
export interface BleFollowStatus {
  phy?: BlePhy;
  state: 'waiting' | 'acquiring' | 'tracking' | 'lost' | 'stopped';
  message: string;
  channel: number;
  frequencyHz: number;
  accessAddress: number;
  crcInit: number;
  intervalUs: number;
  clockUncertaintyUs: number;
  retunes: number;
  skippedEvents: number;
  verifiedEvents: number;
  /** IQ samples the native queue dropped while following (timing is kept). */
  queueDroppedSamples?: number;
  /** Decoded packets dropped because the native packet queue was full. */
  packetQueueDrops?: number;
  /** Connection packets that fit two events: kept as liveness, not timing. */
  ambiguousPackets?: number;
}
export interface RadioStatus {
  follow?: BleFollowStatus;
  auxFollow?: BleAuxFollowStatus;
  periodicFollow?: BlePeriodicFollowStatus;
  state: 'idle' | 'starting' | 'streaming' | 'error';
  message: string;
  /** Starting: the USB receiver is unplugged; reception resumes when it is back. */
  waitingForDevice?: boolean;
  /** The Pluto came back at this USB URI; the receiver now uses it. */
  iioUri?: string;
}
export interface BlePeriodicFollowStatus {
  state: 'waiting' | 'acquiring' | 'tracking' | 'lost' | 'stopped';
  message: string;
  channel: number;
  frequencyHz: number;
  phy: BlePhy;
  intervalUs: number;
  accessAddress: number;
  crcInit: number;
  event?: number;
  verifiedEvents: number;
  verifiedChains: number;
  missedWindows: number;
  skippedWindows: number;
  rejectedPackets: number;
  ambiguousPackets: number;
  skippedChains: number;
  retunes: number;
}
export interface BleAuxFollowStatus {
  state: 'waiting' | 'scheduled' | 'receiving' | 'stopped';
  message: string;
  channel: number;
  frequencyHz: number;
  phy: BlePhy;
  observedPointers: number;
  verifiedPackets: number;
  skippedLate: number;
  missedWindows: number;
  rejectedPointers: number;
  retunes: number;
}
export interface NativePacket extends GpsMetadata, NbiotFields, RfidFields {
  captureContext?: 'matched-observation';
  bleAuxType?: Frame['bleAuxType'];
  iqRef?: string;
  integrity?: Frame['integrity'];
  protocol: Protocol;
  bytes: number[];
  time: number;
  channel: number;
  frequencyHz: number;
  sampleRateHz: number;
  firstSample: number;
  endSample: number;
  crcInit?: number;
  /** BLE PHY, the ESB data rate, the DSRC link or the RFID link. */
  phy?: ReceivedBlePhy | EsbRate | DsrcLink | RfidLink;
  dsrcSubcarrierHz?: number;
  /** CRC init recovered from the connection's own traffic (connection discovery). */
  bleDiscovered?: boolean;
  bleDirection?: BleDirection;
  bleRole?: 'periodic-advertising';
  malformed?: string;
  periodicEvent?: number;
  bleCteUs?: number;
  bleCteComplete?: boolean;
  customSyncErrors?: number;
  lora?: LoraMetadata;
  loraReplayEndSample?: number;
  esbAddressWidth?: number;
  esbCrcBytes?: number;
  wifiRateMbps?: number;
  wifiPhy?: 'ofdm' | 'dsss' | 'cck' | 'ht';
  wifiHt?: WifiHt;
  uwb?: UwbInfo;
  wifiPreamble?: 'long' | 'short';
  ltePci?: number;
  ltePrb?: number;
  ltePorts?: number;
  lteSfn?: number;
  lteTdd?: boolean;
  lteChannel?: LteChannel;
  lteRnti?: 65534 | 65535;
  lteSubframe?: number;
  lteMcs?: number;
  lteRv?: number;
  /** Cell reference-signal SNR and RSRQ (dB) and RSRP (one reference element,
   * dB re full-scale input: uncalibrated, gain dependent) of the subframe
   * that decoded. MIB: central 6 PRB; SI and paging: whole cell. */
  lteSnrDb?: number;
  lteRsrpDb?: number;
  lteRsrqDb?: number;
  /** Burst-received frames: mean power over the frame's own samples, whole
   * sampled band (dBFS, uncalibrated, gain dependent). */
  levelDb?: number;
  lteContext?: LteReceiveContext;
  lteTransportFirstSample?: number;
  lteTransportEndSample?: number;
  /** 5G NR MIB (BCCH-BCH) from one SS/PBCH block; PBCH CRC verified. */
  nrChannel?: 'bcch-bch';
  nrPci?: number;
  nrSfn?: number;
  nrHalfFrame?: boolean;
  nrSsbIndex?: number;
  nrScsKhz?: 15 | 30;
  nrKSsb?: number;
  nrSsbFrequencyHz?: number;
  /** PSS/SSS SNR (dB) and RSRP (dB re full-scale input, gain dependent). */
  nrSnrDb?: number;
  nrRsrpDb?: number;
  nrContext?: NrReceiveContext;
  fecErrors?: number;
  deviceSerial?: string;
  captureEpoch?: number;
  timeUncertaintyUs?: number;
  connectionEvent?: number;
}
export interface RadioBridge {
  info(request?: { backend: 'pluto' | 'fsw'; uri?: string }): Promise<RadioDeviceInfo>;
  /** reconnect: resume by itself after the USB device is unplugged and plugged back in. */
  start(config: RadioConfig, options?: { reconnect?: boolean }): Promise<void>;
  stop(): Promise<void>;
  onPackets(fn: (batch: { packets: NativePacket[]; dropped: number }) => void): () => void;
  onSpectrum(fn: (data: SpectrumData) => void): () => void;
  onSweep?(fn: (frame: SweepFrame) => void): () => void;
  onStatus(fn: (data: RadioStatus) => void): () => void;
}
declare global {
  interface Window {
    iq?: IqBridge;
    radio?: RadioBridge;
    dissector?: DissectorBridge;
    zigbeeKeys?: ZigbeeKeyBridge;
    lorawanKeys?: LoRaWanKeyBridge;
    livePcap?: LivePcapBridge;
    tee?: TeeBridge;
    /** Commands chosen in the desktop application menu. */
    appMenu?: { onCommand(fn: (command: string) => void): () => void };
    updates?: UpdateBridge;
    diagnostics?: {
      collect(): Promise<import('./diagnostics').MainDiagnostics>;
      /** Opens the bug-report form with the build and report filled in. */
      report(build: string, report: string): Promise<void>;
    };
  }
}
export interface UpdateCheckResult {
  current: string;
  latest: string;
  newer: boolean;
  url: string;
}
export interface UpdateBridge {
  /** automatic: the launch check; null when this build skips it (development, tests). */
  check(automatic?: boolean): Promise<UpdateCheckResult | null>;
  open(url: string): Promise<void>;
}
export interface TeeState {
  enabled: boolean;
  path: string;
  clients: number;
  error: string | null;
  mcp?: { command: string; args: string[]; env: Record<string, string> };
  /** Whether connected agents may control the radio (opt-in). */
  control?: boolean;
}
export interface TeeControlRequest {
  id: number;
  action:
    | 'state'
    | 'set_receiver'
    | 'start_receiver'
    | 'stop_receiver'
    | 'record_iq'
    | 'set_mask'
    | 'start_discovery'
    | 'stop_discovery';
  args: Record<string, unknown>;
}
export interface TeeBridge {
  state(): Promise<TeeState>;
  enable(): Promise<TeeState>;
  disable(): Promise<TeeState>;
  finding(report: object): Promise<void>;
  onState(fn: (state: TeeState) => void): () => void;
  allowControl?(allowed: boolean): Promise<TeeState>;
  onControl?(fn: (request: TeeControlRequest) => Promise<unknown>): () => void;
}

export interface LivePcapBatch {
  linkType: number;
  snaplen: number;
  records: Uint8Array;
}
export interface LivePcapState {
  active: boolean;
  path?: string;
  frames: number;
  bytes: number;
  files: { path: string; linkType: number; frames: number }[];
  error: string | null;
}
export interface LivePcapBridge {
  start(): Promise<LivePcapState>;
  append(batches: LivePcapBatch[]): Promise<LivePcapState>;
  stop(): Promise<LivePcapState>;
  state(): Promise<LivePcapState>;
  onState(fn: (state: LivePcapState) => void): () => void;
}

export interface IqTake {
  datatype?: 'ci8' | 'ci16_le';
  adcBits?: number;
  id: string;
  name: string;
  created: string;
  imported: boolean;
  samples: number;
  firstSample: number;
  sampleRateHz: number;
  centerFrequencyHz: number;
  config?: RadioConfig;
  epochMs?: number;
  synthetic?: boolean;
  reason: string;
  /** Mask trigger takes: the window that crossed the mask, in take samples. */
  trigger?: {
    firstSample: number;
    endSample: number;
    frequencyHz: number;
    levelDb: number;
    maskDb: number;
  };
  queueDroppedSamples: number;
  deviceShortfalls?: number;
  packetOverflow: number;
  packets: NativePacket[];
}
export interface IqState {
  active: { id: string; started: number; seconds: number; saving: boolean } | null;
  captures: (Omit<IqTake, 'packets'> & { packetCount: number })[];
  error?: string;
  /** Takes kept by the mask trigger since the app started. */
  maskTakes?: number;
  /** Why the last mask trigger was not kept. */
  maskError?: string;
}
export interface IqOverview {
  activity: {
    firstSample: number;
    endSample: number;
    lowBin: number;
    highBin: number;
    peakDb: number;
  }[];
  firstSample: number;
  sampleCount: number;
  totalSamples: number;
  columns: number;
  fftSize: number;
  timeColumns: number;
  frequencyBins: number;
  envelope: number[][];
  spectrumWindows: number[];
  spectrum: number[];
}
export interface IqBridge {
  frame(reference: string): Promise<{ id: string; packet: number }>;
  list(): Promise<IqState>;
  take(id: string): Promise<IqTake>;
  start(config: RadioConfig, seconds: number): Promise<IqState>;
  stop(): Promise<IqState>;
  overview(
    id: string,
    first: number,
    end: number,
    columns: number,
    slot?: 'timeline' | 'detail',
  ): Promise<IqOverview>;
  decode(
    id: string,
    first: number,
    end: number,
    settings?: RadioConfig,
    selectedPacket?: number,
  ): Promise<IqDecodeResult>;
  cancelDecode(): Promise<void>;
  cancelAnalysis(): Promise<void>;
  save(
    id: string,
    first: number,
    end: number,
    description: string,
  ): Promise<{ path: string; samples: number; sha512: string } | null>;
  open(): Promise<string | null>;
  remove(id: string): Promise<void>;
  onState(fn: (state: IqState) => void): () => void;
}
export interface IqDecodeResult {
  firstSample: number;
  endSample: number;
  processedSamples: number;
  omittedPackets: number;
  elapsedMs: number;
  config: RadioConfig;
  packets: (NativePacket & { referenceIndex?: number })[];
}
