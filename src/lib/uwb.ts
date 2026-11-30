import type { UwbInfo } from './types';

/** IEEE 802.15.4 HRP UWB: received through the R&S FSW at 998.4 MS/s. */
export const UWB_SAMPLE_RATE = 998.4;
/** UWB capture lengths (ms): IF-power-triggered, short enough to fetch quickly. */
export const UWB_CAPTURE_MS = [0.25, 1, 5];
export const UWB_DEFAULT_TRIGGER_DBM = -50;
/** Narrowband channel centres (MHz). */
export const UWB_CHANNELS: readonly { channel: number; frequency: number }[] = [
  { channel: 0, frequency: 499.2 },
  { channel: 1, frequency: 3494.4 },
  { channel: 2, frequency: 3993.6 },
  { channel: 3, frequency: 4492.8 },
  { channel: 5, frequency: 6489.6 },
  { channel: 6, frequency: 6988.8 },
  { channel: 8, frequency: 7488 },
  { channel: 9, frequency: 7987.2 },
  { channel: 10, frequency: 8486.4 },
  { channel: 12, frequency: 8985.6 },
  { channel: 13, frequency: 9484.8 },
  { channel: 14, frequency: 9984 },
];
export const uwbFrequency = (channel: number | null) =>
  UWB_CHANNELS.find((c) => c.channel === channel)?.frequency ?? null;
const rate = (kbps: number) => (kbps === 110 ? '0.11' : (kbps / 1000).toFixed(2));
/** One-line PHY summary for the inspector. */
export function uwbSummary(m: UwbInfo) {
  return [
    `HRP UWB code ${m.code}`,
    `${m.prfMhz} MHz PRF`,
    `${rate(m.rateKbps)} Mb/s (PHR ${rate(m.phrRateKbps)})`,
    m.sfd === 'long' ? 'long SFD' : `SFD ${m.sfd}`,
    m.sts ? 'STS (SP1) skipped' : '',
    m.ranging ? 'ranging' : '',
    `preamble ${m.preambleSymbols} symbols seen (PHR: ${m.preambleField})`,
    m.rsCorrections
      ? `RS corrected ${m.rsCorrections} symbol${m.rsCorrections === 1 ? '' : 's'}`
      : '',
    m.phrCorrected ? 'PHR 1 bit corrected' : '',
    `CFO ${m.cfoHz >= 0 ? '+' : ''}${(m.cfoHz / 1000).toFixed(1)} kHz`,
    `RMARKER sample ${m.rmarkerSample.toFixed(2)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}
