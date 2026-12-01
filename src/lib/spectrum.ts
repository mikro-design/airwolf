import type { BlePhy } from './types';
import { receiverPreset } from './receiver';

// The center frequency is the plot center, as on a spectrum analyzer.
// Offset reception captures an asymmetric band around that channel: the
// spans of the zoom steps are its symmetric intersection, and Full capture
// widens the view until it holds the whole sampled band, leaving the side
// beyond it empty rather than inventing FFT bins. `pan` (MHz) moves the view
// off the center frequency, never past the sampled band.
export const SPECTRUM_ZOOMS = ['capture', 1, 2, 4, 8, 16, 32] as const;
export type SpectrumZoom = (typeof SPECTRUM_ZOOMS)[number];

export function spectrumViewport(
  frequency: number,
  sampleRate: number,
  lo: number,
  zoom: number | 'capture' = 1,
  pan = 0,
) {
  const maxSpan = Math.max(0, sampleRate - 2 * Math.abs(lo - frequency));
  const span = zoom === 'capture' ? sampleRate + 2 * Math.abs(lo - frequency) : maxSpan / zoom;
  const home = frequency;
  // A view narrower than the band stays inside it; a wider one keeps the
  // whole band in view.
  const room = Math.abs(sampleRate - span) / 2;
  const center = Math.min(lo + room, Math.max(lo - room, home + pan));
  return {
    maxSpan,
    span,
    center,
    /** How far the view sits from its home center, after clamping. */
    pan: center - home,
    cropStart: (center - span / 2 - lo) / sampleRate + 0.5,
    cropWidth: span / sampleRate,
  };
}

export function spectrumChannelGuide(profile: string, frequency: number, phy: BlePhy = '1m') {
  const preset = receiverPreset(profile, frequency);
  if (!preset) return null;
  if (profile === 'ble')
    return {
      label: `BLE CH ${preset.channel} · ${phy === '2m' ? 'LE 2M' : phy === 'coded' ? 'LE Coded' : 'LE 1M'}`,
      spacingMHz: 2,
      // Core 6.1 Vol 6 Part A §§2, 3.1: nominal h=0.5, Δf=h*Rs/2.
      // These are nominal frequency excursions, not an occupied-bandwidth mask.
      deviationKHz: phy === '2m' ? 500 : 250,
    };
  if (profile === 'uwb')
    return {
      label: `UWB CH ${preset.channel} · HRP`,
      // Narrowband HRP channels are 499.2 MHz wide, centres 499.2 MHz apart.
      spacingMHz: 499.2,
      deviationKHz: null,
    };
  if (profile === 'zigbee' || profile === '15p4')
    return {
      label: `${profile === 'zigbee' ? 'Zigbee' : '802.15.4'} CH ${preset.channel} · O-QPSK`,
      // 2.4 GHz channel plan: 2405 + 5*(k-11) MHz. Guides mark midpoints
      // between channel centers; O-QPSK has no FSK deviation to display.
      spacingMHz: 5,
      deviationKHz: null,
    };
  return null;
}

// FFT-shifted bin k is at LO - Fs/2 + k*Fs/N. Preserve the strongest
// bin in each pixel bucket: selecting one bin would erase narrow signals.
export function spectrumPixels(
  values: readonly number[],
  start: number,
  width: number,
  columns: number,
  detector: 'peak' | 'mean' = 'peak',
) {
  const output = new Float32Array(columns);
  for (let col = 0; col < columns; col++) {
    const left = (start + (width * col) / columns) * values.length;
    const right = (start + (width * (col + 1)) / columns) * values.length;
    // Outside the sampled band (a Full capture view wider than it): no data.
    if (right <= 1e-9 || left >= values.length - 1e-9) {
      output[col] = NaN;
      continue;
    }
    const first = Math.max(0, Math.min(values.length - 1, Math.ceil(left - 1e-9)));
    const end = Math.max(first + 1, Math.min(values.length, Math.ceil(right - 1e-9)));
    let peak = -120,
      power = 0;
    for (let bin = first; bin < end; bin++) {
      if (detector === 'mean') power += 10 ** (values[bin] / 10);
      else peak = Math.max(peak, values[bin]);
    }
    output[col] = detector === 'mean' ? 10 * Math.log10(power / (end - first)) : peak;
  }
  return output;
}

/** The demo's synthetic 512-bin spectrum (dBFS) at an animation phase. */
export function syntheticSpectrum(phase: number) {
  return Array.from({ length: 512 }, (_, i) => {
    const x = i / 511,
      noise = Math.sin(i * 78.13 + phase * 2.3) * Math.sin(i * 31.1 + phase) * 5;
    const signal = Math.exp(-Math.pow((x - 0.5) / 0.087, 8)) * (35 + Math.sin(phase * 0.34) * 12);
    const side =
      Math.exp(-Math.pow((x - 0.19) / 0.018, 2)) * 17 +
      Math.exp(-Math.pow((x - 0.83) / 0.032, 4)) * (16 + Math.sin(phase * 0.13) * 8);
    return -96 + noise + signal + side;
  });
}

/**
 * Exponential smoothing in linear power: `smoothing` is the new trace's
 * weight (1 shows the new trace unchanged).
 */
export function smoothSpectrum(previous: number[], next: number[], smoothing: number) {
  return smoothing === 1
    ? next
    : next.map((value, i) => {
        const before = previous[i] ?? value;
        return (
          10 * Math.log10((1 - smoothing) * 10 ** (before / 10) + smoothing * 10 ** (value / 10))
        );
      });
}
