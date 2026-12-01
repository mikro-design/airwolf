// The Display settings row: detector, level axis, span, extra traces,
// persistence decay, smoothing and waterfall scale.
import { persistenceHalfLives } from '../../lib/persistence';
import type { DisplaySettings } from './draw';

export default function DisplayControls({
  hidden,
  display,
  onChange,
  maxSpan,
  sampleRate,
  onSmoothing,
  onClear,
}: {
  hidden: boolean;
  display: DisplaySettings;
  onChange: (patch: Partial<DisplaySettings>) => void;
  maxSpan: number;
  sampleRate: number;
  /** Smoothing restarts the displayed trace before it changes. */
  onSmoothing: (smoothing: number) => void;
  onClear: () => void;
}) {
  const {
    detector,
    reference,
    range,
    zoom,
    minHold,
    averageOn,
    powerOn,
    halfLife,
    smoothing,
    waterfallFloor,
    waterfallRange,
  } = display;
  return (
    <div className="spectrum-controls" hidden={hidden}>
      <label title="Peak preserves bursts. Mean power measures average FFT power; peak noise readings are biased high.">
        Detector{' '}
        <select
          aria-label="FFT detector"
          value={detector}
          onChange={(e) => onChange({ detector: e.target.value as 'peak' | 'mean' })}
        >
          <option value="peak">Peak · bursts</option>
          <option value="mean">Mean power · floor</option>
        </select>
      </label>
      <label>
        Reference{' '}
        <select
          aria-label="Spectrum reference dBFS"
          value={reference}
          onChange={(e) => onChange({ reference: Number(e.target.value) })}
        >
          {[0, -10, -20, -30, -40, -50, -60].map((n) => (
            <option key={n} value={n}>
              {n} dBFS
            </option>
          ))}
        </select>
      </label>
      <label>
        Range{' '}
        <select
          aria-label="Spectrum range dB"
          value={range}
          onChange={(e) => onChange({ range: Number(e.target.value) })}
        >
          {[40, 60, 80, 100, 120].map((n) => (
            <option key={n} value={n}>
              {n} dB
            </option>
          ))}
        </select>
      </label>
      <label>
        Span{' '}
        <select
          aria-label="Displayed spectrum span"
          value={zoom}
          onChange={(e) =>
            onChange({ zoom: e.target.value === 'capture' ? 'capture' : Number(e.target.value) })
          }
        >
          {[1, 2, 4, 8, 16, 32].map((n) => (
            <option key={n} value={n}>
              {maxSpan / n} MHz
            </option>
          ))}
          <option value="capture">{sampleRate} MHz · Full capture</option>
        </select>
      </label>
      <label title="Lowest level seen in each bin since enabled or cleared.">
        <input
          type="checkbox"
          checked={minHold}
          onChange={(e) => onChange({ minHold: e.target.checked })}
        />{' '}
        Min hold
      </label>
      <label title="Average of the displayed trace in linear power; each update moves it 1/16 of the way (about one second at 15 updates/s).">
        <input
          type="checkbox"
          checked={averageOn}
          onChange={(e) => onChange({ averageOn: e.target.checked })}
        />{' '}
        Average trace
      </label>
      <label title="Integrated power and 99% occupied bandwidth in the channel guide's band (the displayed span without a guide), corrected for the Hann window's 1.5-bin noise bandwidth. Use the Mean detector for average power; Peak reads high on noise.">
        <input
          type="checkbox"
          checked={powerOn}
          onChange={(e) => onChange({ powerOn: e.target.checked })}
        />{' '}
        Channel power
      </label>
      <label title="How quickly persistence forgets: older spectra fade with this half-life.">
        Persistence{' '}
        <select
          aria-label="Persistence decay"
          value={String(halfLife)}
          onChange={(e) => onChange({ halfLife: Number(e.target.value) })}
        >
          {persistenceHalfLives.map((h) => (
            <option key={h.label} value={String(h.ms)}>
              {h.label}
            </option>
          ))}
        </select>
      </label>
      <label title="Smooths the selected detector across display updates. Smoothing Peak does not produce mean power.">
        Smooth{' '}
        <select
          aria-label="Spectrum averaging"
          value={smoothing}
          onChange={(e) => onSmoothing(Number(e.target.value))}
        >
          <option value={1}>Off</option>
          <option value={0.35}>Light</option>
          <option value={0.1}>Strong</option>
        </select>
      </label>
      <label>
        Waterfall floor{' '}
        <select
          aria-label="Waterfall floor dBFS"
          value={waterfallFloor}
          onChange={(e) => onChange({ waterfallFloor: Number(e.target.value) })}
        >
          {[-120, -110, -100, -90, -80, -70, -60].map((n) => (
            <option key={n} value={n}>
              {n} dBFS
            </option>
          ))}
        </select>
      </label>
      <label>
        Contrast{' '}
        <select
          aria-label="Waterfall range dB"
          value={waterfallRange}
          onChange={(e) => onChange({ waterfallRange: Number(e.target.value) })}
        >
          {[20, 40, 60, 80, 100].map((n) => (
            <option key={n} value={n}>
              {n} dB
            </option>
          ))}
        </select>
      </label>
      <button className="text-button" onClick={onClear}>
        Clear traces
      </button>
    </div>
  );
}
