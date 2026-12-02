// Pure helpers for the spectrum plot: axis mapping, waterfall colours and the
// text the spectrum panel shows. No canvas or React here.
import type { ChannelPower } from './channel-power';
import type { Frame, SpectrumData } from './types';

/** Top of the spectrum's level band and its margin to the waterfall (px). */
export const levelBandTop = 12;
export const levelBandInset = 22;

/** The y of a level in the spectrum's level band, clamped to the band. */
export function levelY(db: number, reference: number, range: number, plotH: number) {
  return (
    levelBandTop + Math.max(0, Math.min(1, (reference - db) / range)) * (plotH - levelBandInset)
  );
}

/** The first and last bins of an n-bin trace inside the cropped view. */
export function visibleBins(n: number, cropStart: number, cropWidth: number) {
  return {
    first: Math.max(0, Math.ceil(n * cropStart - 1e-9)),
    last: Math.min(n - 1, Math.floor(n * (cropStart + cropWidth))),
  };
}

/**
 * Write the waterfall colour for a level `a` (0 floor .. 1 floor + range) as
 * opaque RGBA at `offset`.
 */
export function waterfallPixel(data: Uint8ClampedArray, offset: number, a: number) {
  data[offset] = a < 0.35 ? 9 + a * 24 : a < 0.7 ? 20 + (a - 0.35) * 155 : 80 + (a - 0.7) * 570;
  data[offset + 1] =
    a < 0.35 ? 20 + a * 66 : a < 0.7 ? 56 + (a - 0.35) * 215 : 130 + (a - 0.7) * 260;
  data[offset + 2] =
    a < 0.35 ? 33 + a * 80 : a < 0.7 ? 71 + (a - 0.35) * 95 : 105 - (a - 0.7) * 200;
  data[offset + 3] = 255;
}

export const formatDb = (value: number | null) => (value === null ? '—' : value.toFixed(1));
export const formatDelta = (value: number | null, digits: number) =>
  value === null ? '—' : `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}`;

/** The channel-power readout over the plot. */
export function channelPowerText(result: ChannelPower, detector: 'peak' | 'mean') {
  const bandMHz = result.high - result.low;
  return `Channel power ${result.powerDb.toFixed(1)} dBFS in ${bandMHz.toFixed(bandMHz < 1 ? 3 : 2)} MHz · 99% OBW ${result.obwMHz.toFixed(result.obwMHz < 1 ? 3 : 2)} MHz${detector === 'peak' ? ' · peak detector' : ''}`;
}

/** The spectrum footer: receiver counters in live mode. */
export function spectrumFooterText(
  mode: 'demo' | 'live' | 'import',
  selected: Frame | undefined,
  data: SpectrumData | null,
) {
  return selected && mode === 'demo'
    ? `${selected.channel === null ? 'Demo' : `Demo channel ${selected.channel}`} · selected frame #${selected.id}`
    : mode === 'live'
      ? `Native DSP${data?.transportContinuity === 'unverified' ? ' · transport continuity unverified' : ''} · ${data?.queueDroppedSamples.toLocaleString() ?? 0} dropped samples${data?.deviceShortfalls ? ` · ${data.deviceShortfalls.toLocaleString()} device overruns (samples lost before USB)` : ''}${data?.deviceOverflows ? ` · ${data.deviceOverflows.toLocaleString()} receive overflows (samples lost before USB; lower the sample rate)` : ''}${data?.sourceGapSamples && data.samples ? ` · captures cover ${Math.round(100 * (1 - data.sourceGapSamples / data.samples))}% of air time` : ''} · ${data?.decodedFrames ?? 0} decoded${data?.lteSiFrames === undefined ? '' : ` · ${data.lteSiFrames} system info`}${data?.ltePagingFrames === undefined ? '' : ` · ${data.ltePagingFrames} paging`}${data?.lteSiQueueDrops ? ` · ${data.lteSiQueueDrops} broadcast scans skipped` : ''}${data?.wifiUnsupportedFrames ? ` · ${data.wifiUnsupportedFrames} 802.11ac/ax, HT40 or multi-stream frames not decoded` : ''}${data?.wifiUndecodedFrames ? ` · ${data.wifiUndecodedFrames} OFDM receptions undecodable` : ''} · ${data?.syncCandidates ?? 0} sync candidates · ${data?.crcFailures ?? 0} ${data?.decoder === 'gps' ? 'parity failures' : data?.decoder === 'lte' ? 'system-information CRC failures' : 'checksum failures'}`
      : 'Spectrum and packets share the tuned channel';
}
