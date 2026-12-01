// The spectrum panel: toolbar, receiver line, plot, display settings, mask
// trigger and footer. It owns the display settings and markers; the plot
// draws each live frame from the store without rendering the rest.
import { useEffect, useMemo, useState } from 'react';
import { Crosshair } from 'lucide-react';
import type { BlePhy, Frame } from '../lib/types';
import type { ChannelGuide } from '../lib/wideband';
import { SPECTRUM_ZOOMS, spectrumChannelGuide, spectrumViewport } from '../lib/spectrum';
import { useSpectrum, type SpectrumStore } from '../lib/spectrum-store';
import { SpectrumTraces } from '../lib/spectrum-traces';
import { useSpectrumMarkers } from '../hooks/useSpectrumMarkers';
import type { DisplaySettings } from './spectrum/draw';
import SpectrumPlot from './spectrum/SpectrumPlot';
import SpectrumToolbar, { type SpectrumLayout } from './spectrum/SpectrumToolbar';
import DisplayControls from './spectrum/DisplayControls';
import MaskControls, { type MaskProps } from './spectrum/MaskControls';
import SpectrumFooter from './spectrum/SpectrumFooter';

interface Props {
  frequency: number;
  sampleRate: number;
  profile: string;
  blePhy?: BlePhy;
  channelGuide?: ChannelGuide;
  running: boolean;
  mode: 'demo' | 'live' | 'import';
  /** Live spectrum frames. */
  store: SpectrumStore;
  selected?: Frame;
  onTune: (frequency: number) => void;
  /** Frequency-mask trigger (live reception only). */
  mask?: MaskProps;
  layout: SpectrumLayout;
  onLayout: (layout: SpectrumLayout) => void;
}

const initialDisplay: DisplaySettings = {
  detector: 'peak',
  hold: false,
  reference: -20,
  range: 80,
  zoom: 1,
  smoothing: 1,
  waterfallFloor: -100,
  waterfallRange: 60,
  minHold: false,
  averageOn: false,
  powerOn: false,
  persistence: false,
  halfLife: 3000,
  traceVersion: 0,
};

export default function Spectrum({
  frequency,
  sampleRate,
  profile,
  blePhy,
  channelGuide,
  running,
  mode,
  store,
  selected,
  onTune,
  mask,
  layout,
  onLayout,
}: Props) {
  const { expanded, collapsed, controls } = layout;
  const [traces] = useState(() => new SpectrumTraces());
  const [display, setDisplay] = useState(initialDisplay);
  const change = (patch: Partial<DisplaySettings>) =>
    setDisplay((current) => ({ ...current, ...patch }));
  const [maskOpen, setMaskOpen] = useState(false);
  const maskPoints = mask?.config?.points ?? null;
  const markers = useSpectrumMarkers(traces);
  // Only these change with retuning, not with every frame.
  const liveCenterHz = useSpectrum(store, (data) => data?.centerFrequencyHz);
  const overlapping = useSpectrum(store, (data) => data?.spectrumHopSamples === 1024);
  const hardwareFrequency = mode === 'live' && liveCenterHz ? liveCenterHz / 1e6 : frequency;
  // Dragging pans the view within the sampled band without retuning; the
  // wheel zooms around the cursor. Retuning or a new rate re-centres.
  const [pan, setPan] = useState(0);
  useEffect(() => setPan(0), [frequency, sampleRate, hardwareFrequency]);
  const { span, maxSpan, center, cropStart, cropWidth, ...view } = spectrumViewport(
    frequency,
    sampleRate,
    hardwareFrequency,
    display.zoom,
    pan,
  );
  const panned = Math.abs(view.pan) > 1e-9;
  const home = (zoom: typeof display.zoom) => (zoom === 'capture' ? hardwareFrequency : frequency);
  /** One zoom step in (+1) or out (-1), keeping `anchor` (MHz) where it is on screen. */
  const zoomAt = (step: 1 | -1, anchor: number) => {
    const index = SPECTRUM_ZOOMS.indexOf(display.zoom as (typeof SPECTRUM_ZOOMS)[number]);
    const next = SPECTRUM_ZOOMS[Math.max(0, Math.min(SPECTRUM_ZOOMS.length - 1, index + step))];
    if (next === display.zoom) return;
    const nextSpan = spectrumViewport(frequency, sampleRate, hardwareFrequency, next).span;
    const ratio = span ? (anchor - center) / span : 0;
    change({ zoom: next });
    setPan(anchor - ratio * nextSpan - home(next));
  };
  const guide = useMemo<ChannelGuide | null>(
    () =>
      mode === 'import' ? null : (channelGuide ?? spectrumChannelGuide(profile, frequency, blePhy)),
    [profile, frequency, blePhy, mode, channelGuide],
  );
  return (
    <section
      id="spectrum-pane"
      className={`panel spectrum-panel ${expanded ? 'expanded' : ''} ${controls ? 'show-controls' : ''} ${collapsed ? 'collapsed' : ''}`}
      aria-label="Spectrum and waterfall"
    >
      <SpectrumToolbar
        mode={mode}
        detector={display.detector}
        markerCount={markers.markers.length}
        onPeakSearch={markers.peakSearch}
        onAddMarker={markers.addMarker}
        mask={mask}
        maskOpen={maskOpen}
        onMaskOpen={setMaskOpen}
        hold={display.hold}
        persistence={display.persistence}
        onToggle={(setting) =>
          setDisplay((current) => ({ ...current, [setting]: !current[setting] }))
        }
        layout={layout}
        onLayout={onLayout}
      />
      <div className="spectrum-meta">
        <span
          title={
            hardwareFrequency !== frequency
              ? `Hardware LO ${hardwareFrequency.toFixed(3)} MHz; offset tuning keeps the channel away from the DC spike. Sampled band ${(hardwareFrequency - sampleRate / 2).toFixed(3)}–${(hardwareFrequency + sampleRate / 2).toFixed(3)} MHz. Maximum centered span ${maxSpan} MHz.`
              : 'Receiver and spectrum center frequency'
          }
        >
          <i className="dot amber" /> RX center {frequency.toFixed(3)}{' '}
          <span className="muted">MHz</span>
        </span>
        {display.zoom === 'capture' && (
          <span className="muted" aria-label="Full capture view">
            Full capture · Plot center {center.toFixed(3)} MHz
          </span>
        )}
        {panned && (
          <span className="muted" aria-label="Panned view">
            Plot center {center.toFixed(3)} MHz{' '}
            <button type="button" className="link-button" onClick={() => setPan(0)}>
              Re-centre
            </button>
          </span>
        )}
        {guide && (
          <span
            className="spectrum-channel-guide"
            aria-label="Spectrum channel guide"
            title={`${guide.label}. Blue guides: ${(frequency - guide.spacingMHz / 2).toFixed(3)}–${(frequency + guide.spacingMHz / 2).toFixed(3)} MHz, ${guide.bandwidth ? 'nominal channel bandwidth guide' : `midpoints of ${guide.spacingMHz} MHz channel spacing, not an emission mask`}.${guide.deviationKHz !== null ? ` Green guides: nominal GFSK deviation ±${guide.deviationKHz} kHz (modulation index 0.5), not occupied bandwidth.` : ''}`}
          >
            <span>
              {guide.label} · {guide.spacingMHz} MHz {guide.bandwidth ? 'bandwidth' : 'spacing'}
            </span>
            {guide.deviationKHz !== null && (
              <span className="spectrum-deviation"> · Δf ±{guide.deviationKHz} kHz nom.</span>
            )}
          </span>
        )}
        <span
          className="muted"
          title={`Hann noise bandwidth ${((1.5 * sampleRate * 1e3) / 2047).toFixed(2)} kHz${overlapping ? '; 50% overlapping windows' : ''}. Receiver DC offset removed before the FFT. Tone-normalized power per FFT bin, not calibrated dBm or power/Hz.`}
        >
          Span {span} MHz · Bins {((sampleRate * 1e3) / 2048).toFixed(2)} kHz{' '}
          <span className="divider-text">|</span> Power dBFS/bin
        </span>
        <span className="spectrum-hint">
          <Crosshair size={12} /> Drag to pan · wheel to zoom · click to tune · right-click for a
          marker
        </span>
      </div>
      <SpectrumPlot
        store={store}
        traces={traces}
        mode={mode}
        running={running}
        collapsed={collapsed}
        frequency={frequency}
        sampleRate={sampleRate}
        hardwareFrequency={hardwareFrequency}
        viewport={{ center, span, cropStart, cropWidth }}
        display={display}
        guide={guide}
        maskPoints={maskPoints}
        markers={markers.markers}
        activeMarker={markers.activeMarker}
        setMarkers={markers.setMarkers}
        setActiveMarker={markers.setActiveMarker}
        placeMarker={markers.placeMarker}
        onTune={onTune}
        onPan={(nextCenter) => setPan(nextCenter - home(display.zoom))}
        onZoom={zoomAt}
      />
      <DisplayControls
        hidden={!controls}
        display={display}
        onChange={(patch) => {
          change(patch);
          if (patch.zoom !== undefined) setPan(0);
        }}
        maxSpan={maxSpan}
        sampleRate={sampleRate}
        onSmoothing={(smoothing) => {
          change({ smoothing });
          traces.averaged = [];
        }}
        onClear={() => {
          traces.clear();
          setDisplay((current) => ({ ...current, traceVersion: current.traceVersion + 1 }));
        }}
      />
      <MaskControls
        open={maskOpen}
        mask={mask}
        low={center - span / 2}
        high={center + span / 2}
        heldTrace={() => (display.hold ? traces.peaks : [])}
        hardwareFrequency={hardwareFrequency}
        sampleRate={sampleRate}
      />
      <SpectrumFooter
        store={store}
        mode={mode}
        selected={selected}
        waterfallFloor={display.waterfallFloor}
        waterfallRange={display.waterfallRange}
      />
    </section>
  );
}
