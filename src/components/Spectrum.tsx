import { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Maximize2, Waves } from 'lucide-react';
import type { BlePhy, Frame, SpectrumData } from '../lib/types';
import type { ChannelGuide } from '../lib/wideband';
import { spectrumChannelGuide, spectrumPixels, spectrumViewport } from '../lib/spectrum';
import {
  binFrequency,
  findPeaks,
  frequencyBin,
  freeMarkerId,
  markerReadouts,
  maxMarkers,
  nextPeak,
  snapToPeak,
  strongestBin,
  type MarkerReadout,
  type SpectrumMarker,
} from '../lib/spectrum-markers';
import { MAX_MARGIN_MS, flatMask, learnedMask, maskLevel, type MaskConfig } from '../lib/mask';
import { PersistenceGrid, persistenceHalfLives } from '../lib/persistence';
import { averageTrace, channelPower } from '../lib/channel-power';

// What the last draw showed, for pointer handlers and marker searches.
interface DrawnView {
  bins: number[];
  held: number[] | null;
  lo: number;
  rate: number;
  center: number;
  span: number;
  left: number;
  right: number;
  plotH: number;
  top: number;
  bottom: number;
  rows: number;
  first: number;
  last: number;
}
const markerColor = '#8fd3ff',
  activeMarkerColor = '#d6f1ff';
const formatDb = (value: number | null) => (value === null ? '—' : value.toFixed(1));
const formatDelta = (value: number | null, digits: number) =>
  value === null ? '—' : `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}`;
interface Props {
  frequency: number;
  sampleRate: number;
  profile: string;
  blePhy?: BlePhy;
  channelGuide?: ChannelGuide;
  running: boolean;
  mode: 'demo' | 'live' | 'import';
  data: SpectrumData | null;
  selected?: Frame;
  onTune: (frequency: number) => void;
  /** Frequency-mask trigger (live reception only). */
  mask?: {
    config: MaskConfig | null;
    /** Why it cannot be armed now, if it cannot. */
    unavailable?: string;
    takes: number;
    error?: string;
    onChange: (mask: MaskConfig | null) => void;
  };
  layout: { expanded: boolean; collapsed: boolean; controls: boolean };
  onLayout: (layout: Props['layout']) => void;
}
export default function Spectrum({
  frequency,
  sampleRate,
  profile,
  blePhy,
  channelGuide,
  running,
  mode,
  data,
  selected,
  onTune,
  mask,
  layout,
  onLayout,
}: Props) {
  const { expanded, collapsed, controls } = layout;
  const ref = useRef<HTMLCanvasElement>(null),
    history = useRef<number[][]>([]),
    tick = useRef(0),
    lastData = useRef<SpectrumData | null>(null);
  const waterfall = useRef<HTMLCanvasElement | null>(null);
  const waterfallCache = useRef({ key: '', row: null as number[] | null });
  const [traceVersion, setTraceVersion] = useState(0);
  const [detector, setDetector] = useState<'peak' | 'mean'>('peak');
  const [hold, setHold] = useState(false),
    peaks = useRef<number[]>([]),
    [reference, setReference] = useState(-20),
    [range, setRange] = useState(80),
    [zoom, setZoom] = useState<number | 'capture'>(1),
    [smoothing, setSmoothing] = useState(1),
    [waterfallFloor, setWaterfallFloor] = useState(-100),
    [waterfallRange, setWaterfallRange] = useState(60),
    averaged = useRef<number[]>([]);
  const [minHold, setMinHold] = useState(false),
    [averageOn, setAverageOn] = useState(false),
    [powerOn, setPowerOn] = useState(false),
    [power, setPower] = useState(''),
    mins = useRef<number[]>([]),
    average = useRef<number[]>([]);
  const [persistence, setPersistence] = useState(false),
    [halfLife, setHalfLife] = useState<number>(3000),
    grid = useRef<PersistenceGrid | null>(null),
    gridCanvas = useRef<HTMLCanvasElement | null>(null);
  const [maskShape, setMaskShape] = useState<'flat' | 'learn'>('flat'),
    [maskLevelDb, setMaskLevelDb] = useState(-40),
    [maskMarginDb, setMaskMarginDb] = useState(10),
    [maskPre, setMaskPre] = useState(20),
    [maskPost, setMaskPost] = useState(80),
    [maskProblem, setMaskProblem] = useState<string | null>(null),
    [maskOpen, setMaskOpen] = useState(false);
  const maskPoints = mask?.config?.points ?? null;
  const [markers, setMarkers] = useState<SpectrumMarker[]>([]),
    [activeMarker, setActiveMarker] = useState(0),
    [readouts, setReadouts] = useState<MarkerReadout[]>([]),
    [cursor, setCursor] = useState(''),
    hover = useRef<{ x: number; y: number } | null>(null),
    historyTimes = useRef<number[]>([]),
    drawn = useRef<DrawnView | null>(null),
    redraw = useRef<() => void>(() => {});
  const hardwareFrequency =
    mode === 'live' && data?.centerFrequencyHz ? data.centerFrequencyHz / 1e6 : frequency;
  const { span, maxSpan, center, cropStart, cropWidth } = spectrumViewport(
    frequency,
    sampleRate,
    hardwareFrequency,
    zoom,
  );
  const guide = useMemo<ChannelGuide | null>(
    () =>
      mode === 'import' ? null : (channelGuide ?? spectrumChannelGuide(profile, frequency, blePhy)),
    [profile, frequency, blePhy, mode, channelGuide],
  );
  useEffect(() => {
    history.current = [];
    historyTimes.current = [];
    peaks.current = [];
    grid.current = null;
    mins.current = [];
    average.current = [];
    lastData.current = null;
    averaged.current = [];
  }, [frequency, hardwareFrequency, sampleRate, mode, detector]);
  useEffect(() => {
    if (collapsed) return;
    let raf = 0,
      last = 0;
    const canvas = ref.current!;
    const animate = mode === 'demo' && running;
    const draw = (now: number) => {
      raf = 0;
      if (animate) raf = requestAnimationFrame(draw);
      if (animate && now - last < 90) return;
      last = now;
      const rect = canvas.getBoundingClientRect(),
        dpr = window.devicePixelRatio || 1;
      if (rect.width < 20 || rect.height < 20) return;
      if (
        canvas.width !== Math.floor(rect.width * dpr) ||
        canvas.height !== Math.floor(rect.height * dpr)
      ) {
        canvas.width = rect.width * dpr;
        canvas.height = rect.height * dpr;
      }
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width,
        h = rect.height,
        plotH = h * 0.48,
        left = 45,
        right = w - 15;
      ctx.fillStyle = '#10151a';
      ctx.fillRect(0, 0, w, h);
      ctx.font = '10px ui-monospace, monospace';
      for (let i = 0; i < 5; i++) {
        const y = 12 + (i * (plotH - 22)) / 4;
        ctx.strokeStyle = '#242c33';
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
        ctx.fillStyle = '#71808a';
        ctx.fillText(String(reference - (i * range) / 4), 6, y + 4);
      }
      for (let i = 0; i < 9; i++) {
        const x = left + ((right - left) * i) / 8;
        ctx.strokeStyle = '#222930';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h - 21);
        ctx.stroke();
        ctx.fillStyle = '#7d8995';
        ctx.textAlign = 'center';
        ctx.fillText((center - span / 2 + (span * i) / 8).toFixed(2), x, h - 4);
      }
      ctx.textAlign = 'left';
      if (mode === 'import' || (mode === 'live' && !data)) {
        ctx.fillStyle = '#8f9ca6';
        ctx.textAlign = 'center';
        ctx.fillText(
          mode === 'import'
            ? 'Packet capture has no IQ data. Spectrum unavailable.'
            : running
              ? 'Applying receiver settings…'
              : 'Start the receiver to view incoming IQ.',
          w / 2,
          h / 2,
        );
        ctx.textAlign = 'left';
        return;
      }
      if (running) tick.current++;
      if (mode === 'live' && detector === 'mean' && !data?.meanBins) {
        ctx.fillStyle = '#8f9ca6';
        ctx.textAlign = 'center';
        ctx.fillText('Mean power unavailable from this receiver.', w / 2, h / 2);
        return;
      }
      const t = tick.current;
      const synthetic = (phase: number) =>
        Array.from({ length: 512 }, (_, i) => {
          const x = i / 511,
            noise = Math.sin(i * 78.13 + phase * 2.3) * Math.sin(i * 31.1 + phase) * 5;
          const signal =
            Math.exp(-Math.pow((x - 0.5) / 0.087, 8)) * (35 + Math.sin(phase * 0.34) * 12);
          const side =
            Math.exp(-Math.pow((x - 0.19) / 0.018, 2)) * 17 +
            Math.exp(-Math.pow((x - 0.83) / 0.032, 4)) * (16 + Math.sin(phase * 0.13) * 8);
          return -96 + noise + signal + side;
        });
      const rawBins =
        mode === 'live' && data ? (detector === 'mean' ? data.meanBins! : data.bins) : synthetic(t);
      const fresh = mode === 'demo' ? running : data !== lastData.current;
      if (fresh || !averaged.current.length)
        averaged.current =
          smoothing === 1
            ? rawBins
            : rawBins.map((value, i) => {
                const previous = averaged.current[i] ?? value;
                return (
                  10 *
                  Math.log10(
                    (1 - smoothing) * 10 ** (previous / 10) + smoothing * 10 ** (value / 10),
                  )
                );
              });
      const bins = averaged.current;
      if (!history.current.length && mode === 'demo') {
        history.current = Array.from({ length: 90 }, (_, i) => synthetic(t - i));
        historyTimes.current = history.current.map((_, i) => now - i * 90);
      }
      const newFrame =
        (mode === 'demo' && running) || (mode === 'live' && data !== lastData.current);
      if (newFrame) {
        history.current.unshift(rawBins);
        history.current = history.current.slice(0, 90);
        historyTimes.current.unshift(now);
        historyTimes.current = historyTimes.current.slice(0, 90);
        lastData.current = data;
      }
      if (!history.current.length) {
        history.current = [bins];
        historyTimes.current = [now];
      }
      if (hold) {
        peaks.current = bins.map((v, i) => Math.max(v, peaks.current[i] ?? -120));
      } else peaks.current = [];
      // Min hold and the average trace follow the displayed trace, updated
      // once per received spectrum.
      if (minHold) {
        if (newFrame || mins.current.length !== bins.length)
          mins.current = bins.map((v, i) => Math.min(v, mins.current[i] ?? Infinity));
      } else mins.current = [];
      if (averageOn) {
        if (newFrame || average.current.length !== bins.length)
          average.current = averageTrace(average.current, bins);
      } else average.current = [];
      const path = (values: number[]) => {
        ctx.beginPath();
        const first = Math.max(0, Math.ceil(values.length * cropStart - 1e-9));
        const end = Math.min(
          values.length - 1,
          Math.floor(values.length * (cropStart + cropWidth)),
        );
        for (let i = first; i <= end; i++) {
          const x = left + ((right - left) * (i / values.length - cropStart)) / cropWidth,
            y = 12 + Math.max(0, Math.min(1, (reference - values[i]) / range)) * (plotH - 22);
          if (i === first) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      };
      // Persistence: how often each level was seen at each frequency, drawn
      // under the traces in the spectrum's level band.
      const bandTop = 12,
        bandHeight = plotH - 22;
      if (persistence) {
        const gridColumns = Math.max(1, Math.min(1024, Math.floor(right - left))),
          gridRows = Math.max(1, Math.min(256, Math.floor(bandHeight))),
          view = { cropStart, cropWidth, reference, range };
        // A new grid (first frame, resize, zoom or level axis change) starts
        // from the current spectrum.
        let addFrame = newFrame;
        if (!grid.current?.matches(gridColumns, gridRows, view)) {
          grid.current = new PersistenceGrid(gridColumns, gridRows, view);
          addFrame = true;
        }
        if (addFrame) grid.current.add(rawBins, now, halfLife);
        const canvas = (gridCanvas.current ??= document.createElement('canvas'));
        if (canvas.width !== gridColumns || canvas.height !== gridRows) {
          canvas.width = gridColumns;
          canvas.height = gridRows;
        }
        const image = new ImageData(gridColumns, gridRows);
        grid.current.pixels(image.data);
        canvas.getContext('2d')!.putImageData(image, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(canvas, left, bandTop, right - left, bandHeight);
      } else grid.current = null;
      if (hold) {
        path(peaks.current);
        ctx.strokeStyle = '#667b80';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      if (minHold && mins.current.length) {
        path(mins.current);
        ctx.strokeStyle = '#5f86b0';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      if (averageOn && average.current.length) {
        path(average.current);
        ctx.strokeStyle = '#8fcf9b';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      path(bins);
      ctx.strokeStyle = '#e9aa61';
      ctx.lineWidth = persistence ? 1 : 1.4;
      ctx.stroke();
      // The fill under the trace would hide the persistence density.
      if (!persistence) {
        ctx.lineTo(right, plotH);
        ctx.lineTo(left, plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, 0, 0, plotH);
        grad.addColorStop(0, '#c888363b');
        grad.addColorStop(1, '#c8883603');
        ctx.fillStyle = grad;
        ctx.fill();
      }
      const top = plotH + 7,
        bottom = h - 23;
      if (!waterfall.current) {
        waterfall.current = document.createElement('canvas');
        waterfall.current.width = 256;
        waterfall.current.height = 90;
      }
      const columns = Math.max(1, Math.min(256, Math.floor(right - left)));
      const rows = Math.max(1, Math.min(90, Math.floor(bottom - top)));
      if (waterfall.current.width !== columns || waterfall.current.height !== rows) {
        waterfall.current.width = columns;
        waterfall.current.height = rows;
      }
      const bitmap = waterfall.current.getContext('2d')!;
      const key = `${detector}/${cropStart}/${cropWidth}/${waterfallFloor}/${waterfallRange}/${traceVersion}/${columns}/${rows}`;
      const previous = waterfallCache.current;
      if (previous.key !== key || previous.row !== history.current[0]) {
        const shift = previous.key === key && previous.row === history.current[1];
        if (shift)
          bitmap.drawImage(waterfall.current, 0, 0, columns, rows - 1, 0, 1, columns, rows - 1);
        const pixels = bitmap.createImageData(columns, shift ? 1 : rows);
        for (let row = 0; row < pixels.height; row++) {
          const values = history.current[row];
          if (!values) continue;
          const powers = spectrumPixels(values, cropStart, cropWidth, columns, detector);
          for (let col = 0; col < columns; col++) {
            const a = Math.max(0, Math.min(1, (powers[col] - waterfallFloor) / waterfallRange));
            const offset = (row * columns + col) * 4;
            pixels.data[offset] =
              a < 0.35 ? 9 + a * 24 : a < 0.7 ? 20 + (a - 0.35) * 155 : 80 + (a - 0.7) * 570;
            pixels.data[offset + 1] =
              a < 0.35 ? 20 + a * 66 : a < 0.7 ? 56 + (a - 0.35) * 215 : 130 + (a - 0.7) * 260;
            pixels.data[offset + 2] =
              a < 0.35 ? 33 + a * 80 : a < 0.7 ? 71 + (a - 0.35) * 95 : 105 - (a - 0.7) * 200;
            pixels.data[offset + 3] = 255;
          }
        }
        bitmap.putImageData(pixels, 0, 0);
        waterfallCache.current = { key, row: history.current[0] };
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(waterfall.current, left, top, right - left, bottom - top);
      ctx.fillStyle = '#71808a';
      ctx.fillText('now', 4, top + 9);
      ctx.fillText('older', 3, bottom - 3);
      const marker = (offsetMHz: number, color: string, dash: number[], end: number) => {
        const relative = frequency + offsetMHz - center;
        if (Math.abs(relative) > span / 2) return;
        const x = left + (right - left) * (0.5 + relative / span);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, end);
        ctx.stroke();
        ctx.setLineDash([]);
      };
      if (guide) {
        for (const sign of [-1, 1]) {
          marker((sign * guide.spacingMHz) / 2, '#729cb3aa', [6, 3], bottom);
          if (guide.deviationKHz !== null)
            marker((sign * guide.deviationKHz) / 1000, '#87c9adbb', [2, 3], plotH);
        }
      }
      marker(0, '#f3c38799', [3, 4], bottom);
      // Bins are FFT-shifted around the hardware LO; the plot maps a frequency
      // to x through the displayed center and span.
      const n = bins.length,
        lo = hardwareFrequency,
        xOf = (f: number) => left + (right - left) * (0.5 + (f - center) / span),
        yOf = (db: number) =>
          12 + Math.max(0, Math.min(1, (reference - db) / range)) * (plotH - 22);
      drawn.current = {
        bins,
        held: hold ? peaks.current : null,
        lo,
        rate: sampleRate,
        center,
        span,
        left,
        right,
        plotH,
        top,
        bottom,
        rows,
        first: Math.max(0, Math.ceil(n * cropStart - 1e-9)),
        last: Math.min(n - 1, Math.floor(n * (cropStart + cropWidth))),
      };
      // Channel power over the channel guide's band (the displayed span when
      // there is no guide), from the displayed trace.
      let powerText = '';
      if (powerOn) {
        const half = guide ? guide.spacingMHz / 2 : span / 2,
          mid = guide ? frequency : center,
          result = channelPower(bins, lo, sampleRate, mid - half, mid + half);
        if (result) {
          ctx.fillStyle = '#8fd3ff12';
          ctx.fillRect(xOf(result.low), 12, xOf(result.high) - xOf(result.low), plotH - 22);
          ctx.strokeStyle = '#8fcf9b99';
          ctx.lineWidth = 1;
          for (const edge of [result.obwLow, result.obwHigh]) {
            ctx.beginPath();
            ctx.moveTo(xOf(edge), 12);
            ctx.lineTo(xOf(edge), plotH - 10);
            ctx.stroke();
          }
          const bandMHz = result.high - result.low;
          powerText = `Channel power ${result.powerDb.toFixed(1)} dBFS in ${bandMHz.toFixed(bandMHz < 1 ? 3 : 2)} MHz · 99% OBW ${result.obwMHz.toFixed(result.obwMHz < 1 ? 3 : 2)} MHz${detector === 'peak' ? ' · peak detector' : ''}`;
        }
      }
      setPower((old) => (old === powerText ? old : powerText));
      if (maskPoints) {
        // The armed mask, where it lies inside the view.
        ctx.strokeStyle = '#ff7a6ccc';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        let drawing = false;
        for (let x = left; x <= right; x += 2) {
          const level = maskLevel(maskPoints, center + ((x - left) / (right - left) - 0.5) * span);
          if (level === null) {
            drawing = false;
            continue;
          }
          if (drawing) ctx.lineTo(x, yOf(level));
          else ctx.moveTo(x, yOf(level));
          drawing = true;
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const m of markers) {
        const i = frequencyBin(m.frequency, n, lo, sampleRate);
        if (i < 0 || Math.abs(m.frequency - center) > span / 2) continue;
        const x = xOf(m.frequency),
          y = yOf(bins[i]),
          color = m.id === activeMarker ? activeMarkerColor : markerColor;
        ctx.strokeStyle = color + '88';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x + 5, y);
        ctx.lineTo(x, y + 6);
        ctx.lineTo(x - 5, y);
        ctx.closePath();
        ctx.fill();
        ctx.fillText(`M${m.id}`, Math.min(x + 4, right - 18), Math.max(10, y - 8));
      }
      const rowsOut = markerReadouts(markers, bins, hold ? peaks.current : null, lo, sampleRate, {
        min: minHold ? mins.current : null,
        average: averageOn ? average.current : null,
      });
      setReadouts((old) => (JSON.stringify(old) === JSON.stringify(rowsOut) ? old : rowsOut));
      // Hover readout: frequency and level on the spectrum; on the waterfall
      // also how long ago that row was received.
      let text = '';
      const at = hover.current;
      if (at && at.x >= left && at.x <= right && at.y <= bottom) {
        const perPixel = span / (right - left),
          f = center + ((at.x - left) / (right - left) - 0.5) * span,
          strongestAt = (values: readonly number[]) =>
            strongestBin(values, f - perPixel / 2, f + perPixel / 2, lo, sampleRate),
          i = frequencyBin(f, n, lo, sampleRate);
        ctx.strokeStyle = '#ffffff40';
        ctx.setLineDash([1, 3]);
        ctx.beginPath();
        ctx.moveTo(at.x, 0);
        ctx.lineTo(at.x, bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        if (at.y < top && i >= 0) {
          text = `${f.toFixed(3)} MHz · ${bins[strongestAt(bins)].toFixed(1)} dBFS`;
          // With persistence: how often the level under the pointer was seen.
          const g = grid.current;
          if (g && at.y >= bandTop && at.y < bandTop + bandHeight) {
            const column = Math.floor(((at.x - left) / (right - left)) * g.columns),
              row = Math.floor(((at.y - bandTop) / bandHeight) * g.rows),
              level = reference - ((row + 0.5) / g.rows) * range,
              percent = 100 * g.share(column, row);
            text += ` · ${level.toFixed(0)} dBFS seen ${percent < 1 && percent > 0 ? '<1' : percent.toFixed(0)}%`;
          }
        } else if (at.y >= top && i >= 0) {
          const row = Math.min(rows - 1, Math.floor(((at.y - top) / (bottom - top)) * rows)),
            values = history.current[row],
            when = historyTimes.current[row];
          // Rows not yet received show only the frequency.
          text = `${f.toFixed(3)} MHz`;
          if (values?.length === n)
            text = `${f.toFixed(3)} MHz · ${values[strongestAt(values)].toFixed(1)} dBFS${when === undefined ? '' : ` · ${((now - when) / 1000).toFixed(1)} s ago`}`;
        }
      }
      setCursor((old) => (old === text ? old : text));
    };
    redraw.current = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    const observer = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(draw);
    });
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [
    frequency,
    center,
    cropStart,
    cropWidth,
    sampleRate,
    span,
    running,
    collapsed,
    mode,
    data,
    guide,
    hold,
    reference,
    range,
    zoom,
    smoothing,
    waterfallFloor,
    waterfallRange,
    traceVersion,
    detector,
    persistence,
    halfLife,
    minHold,
    averageOn,
    powerOn,
    markers,
    activeMarker,
    hardwareFrequency,
    maskPoints,
  ]);
  // Place a marker (or move the active one) on bin i of the drawn trace.
  const placeMarker = (i: number, move: boolean) => {
    const view = drawn.current;
    if (!view || i < 0) return;
    const frequency = Math.round(binFrequency(i, view.bins.length, view.lo, view.rate) * 1e6) / 1e6;
    const active = markers.find((m) => m.id === activeMarker),
      id = freeMarkerId(markers);
    // Move the active marker when asked, or when all four are in use.
    const target = (move || id < 0) && (active ?? markers[markers.length - 1]);
    if (target) {
      setMarkers(markers.map((m) => (m.id === target.id ? { ...m, frequency } : m)));
      return;
    }
    setMarkers([...markers, { id, frequency }].sort((x, y) => x.id - y.id));
    setActiveMarker(id);
  };
  const addMarker = () => {
    const view = drawn.current;
    if (!view) return;
    const n = view.bins.length,
      taken = new Set(markers.map((m) => frequencyBin(m.frequency, n, view.lo, view.rate)));
    const free = findPeaks(view.bins, view.first, view.last).find((i) => !taken.has(i));
    placeMarker(free ?? frequencyBin(view.center, n, view.lo, view.rate), false);
  };
  const peakSearch = (next: boolean) => {
    const view = drawn.current;
    if (!view) return;
    const found = findPeaks(view.bins, view.first, view.last);
    const active = markers.find((m) => m.id === activeMarker);
    const current = active
      ? frequencyBin(active.frequency, view.bins.length, view.lo, view.rate)
      : -1;
    placeMarker(next ? nextPeak(found, view.bins, current) : (found[0] ?? -1), markers.length > 0);
  };
  return (
    <section
      id="spectrum-pane"
      className={`panel spectrum-panel ${expanded ? 'expanded' : ''} ${controls ? 'show-controls' : ''} ${collapsed ? 'collapsed' : ''}`}
      aria-label="Spectrum and waterfall"
    >
      <div className="panel-heading">
        <div className="panel-title">
          <Waves size={15} /> Spectrum <span className="muted">/</span>{' '}
          <span className="muted normal">Waterfall</span>
        </div>
        <div className="panel-actions">
          <span className="tiny muted">
            {mode === 'demo'
              ? 'SYNTHETIC IQ'
              : mode === 'live'
                ? `HANN · 2,048 FFT · ${detector === 'mean' ? 'MEAN' : 'PEAK'}`
                : 'NO IQ'}
          </span>
          {mode !== 'import' && (
            <>
              <button
                className="text-button"
                onClick={() => peakSearch(false)}
                title="Put the active marker (or a new one) on the strongest peak in view"
              >
                Peak
              </button>
              <button
                className="text-button"
                onClick={() => peakSearch(true)}
                disabled={!markers.length}
                title="Move the active marker to the next lower peak in view"
              >
                Next peak
              </button>
              <button
                className="text-button"
                onClick={addMarker}
                disabled={markers.length >= maxMarkers}
                title="Add a marker on the strongest peak in view that has none (or at the plot center)"
              >
                Add marker
              </button>
            </>
          )}
          {mask?.config && (
            <span
              className="tag mask-armed"
              role="status"
              aria-label="Mask trigger status"
              title="Every spectrum window above the mask records IQ into a take (IQ panel)."
            >
              Mask armed · {mask.takes} {mask.takes === 1 ? 'take' : 'takes'}
            </span>
          )}
          {mask && (
            <button
              className={`text-button ${mask.config ? 'active' : ''}`}
              onClick={() => setMaskOpen(!maskOpen)}
              aria-expanded={maskOpen}
              title="Record IQ whenever the spectrum rises above a limit line"
            >
              Mask trigger
            </button>
          )}
          <button
            className="text-button"
            onClick={() => {
              onLayout({ ...layout, controls: !controls, collapsed: false });
            }}
            aria-expanded={controls}
          >
            Display settings
          </button>
          <button
            className={`text-button ${hold ? 'active' : ''}`}
            onClick={() => setHold(!hold)}
            aria-pressed={hold}
          >
            Max hold
          </button>
          <button
            className={`text-button ${persistence ? 'active' : ''}`}
            onClick={() => setPersistence(!persistence)}
            aria-pressed={persistence}
            title="Show how often each level occurs at each frequency, under the live trace"
          >
            Persistence
          </button>
          <button
            className="icon-button"
            title={expanded ? 'Restore spectrum size' : 'Expand spectrum'}
            aria-label={expanded ? 'Restore spectrum size' : 'Expand spectrum'}
            aria-pressed={expanded}
            onClick={() => {
              onLayout({ ...layout, expanded: !expanded, collapsed: false });
            }}
          >
            <Maximize2 size={14} />
          </button>
          <button
            className="text-button"
            onClick={() => {
              onLayout({ expanded: false, collapsed: !collapsed, controls: false });
            }}
            aria-expanded={!collapsed}
          >
            {collapsed ? 'Show spectrum' : 'Hide spectrum'}
          </button>
        </div>
      </div>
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
        {zoom === 'capture' && (
          <span className="muted" aria-label="Full capture view">
            Full capture · Plot center {center.toFixed(3)} MHz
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
          title={`Hann noise bandwidth ${((1.5 * sampleRate * 1e3) / 2047).toFixed(2)} kHz${data?.spectrumHopSamples === 1024 ? '; 50% overlapping windows' : ''}. Receiver DC offset removed before the FFT. Tone-normalized power per FFT bin, not calibrated dBm or power/Hz.`}
        >
          Span {span} MHz · Bins {((sampleRate * 1e3) / 2048).toFixed(2)} kHz{' '}
          <span className="divider-text">|</span> Power dBFS/bin
        </span>
        <span className="spectrum-hint">
          <Crosshair size={12} /> Click to tune · right-click for a marker
        </span>
      </div>
      <div className="spectrum-plot">
        {/* Over the plot, so readouts never change the layout. */}
        <div className="spectrum-readouts">
          {power && (
            <span className="spectrum-power" aria-label="Channel power readout">
              {power}
            </span>
          )}
          {cursor && (
            <span className="spectrum-cursor" aria-label="Cursor readout">
              {cursor}
            </span>
          )}
        </div>
        <canvas
          ref={ref}
          aria-label="FFT spectrum and waterfall plot. Click to change center frequency; right-click to place a marker."
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            hover.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            redraw.current();
          }}
          onMouseLeave={() => {
            hover.current = null;
            redraw.current();
          }}
          onContextMenu={(e) => {
            const view = drawn.current;
            if (!view || mode === 'import') return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect(),
              x = e.clientX - rect.left;
            if (x < view.left || x > view.right) return;
            const f = view.center + ((x - view.left) / (view.right - view.left) - 0.5) * view.span,
              n = view.bins.length,
              i = frequencyBin(f, n, view.lo, view.rate),
              // Snap within about 4 px to the peak the click meant.
              radius = Math.max(
                1,
                Math.round((4 / (view.right - view.left)) * (view.span / view.rate) * n),
              );
            placeMarker(i < 0 ? -1 : snapToPeak(view.bins, i, radius), false);
          }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(
              0,
              Math.min(1, (e.clientX - rect.left - 45) / (rect.width - 60)),
            );
            onTune(Math.round((center + (ratio - 0.5) * span) * 1000) / 1000);
          }}
        />
        {readouts.length > 0 && (
          <table className="spectrum-marker-table" aria-label="Spectrum markers">
            <thead>
              <tr>
                <th>Marker</th>
                <th>MHz</th>
                <th>dBFS</th>
                {hold && <th>Max hold</th>}
                {minHold && <th>Min hold</th>}
                {averageOn && <th>Average</th>}
                <th>Δ to M1</th>
                <th>
                  <button
                    className="icon-button"
                    aria-label="Clear markers"
                    title="Clear markers"
                    onClick={() => setMarkers([])}
                  >
                    ×
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {readouts.map((r) => (
                <tr
                  key={r.id}
                  className={r.id === activeMarker ? 'active' : ''}
                  onClick={() => setActiveMarker(r.id)}
                  aria-selected={r.id === activeMarker}
                >
                  <td>M{r.id}</td>
                  <td>{r.frequency.toFixed(4)}</td>
                  <td>{r.level === null ? 'off band' : formatDb(r.level)}</td>
                  {hold && <td>{formatDb(r.held)}</td>}
                  {minHold && <td>{formatDb(r.min)}</td>}
                  {averageOn && <td>{formatDb(r.average)}</td>}
                  <td>
                    {r.deltaKHz === null
                      ? '—'
                      : `${formatDelta(r.deltaKHz, 1)} kHz · ${formatDelta(r.deltaDb, 1)} dB`}
                  </td>
                  <td>
                    <button
                      className="icon-button"
                      aria-label={`Remove M${r.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMarkers((list) => list.filter((m) => m.id !== r.id));
                      }}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="spectrum-controls" hidden={!controls}>
        <label title="Peak preserves bursts. Mean power measures average FFT power; peak noise readings are biased high.">
          Detector{' '}
          <select
            aria-label="FFT detector"
            value={detector}
            onChange={(e) => setDetector(e.target.value as 'peak' | 'mean')}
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
            onChange={(e) => setReference(Number(e.target.value))}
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
            onChange={(e) => setRange(Number(e.target.value))}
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
              setZoom(e.target.value === 'capture' ? 'capture' : Number(e.target.value))
            }
          >
            {[1, 2, 4, 8].map((n) => (
              <option key={n} value={n}>
                {maxSpan / n} MHz
              </option>
            ))}
            <option value="capture">{sampleRate} MHz · Full capture</option>
          </select>
        </label>
        <label title="Lowest level seen in each bin since enabled or cleared.">
          <input type="checkbox" checked={minHold} onChange={(e) => setMinHold(e.target.checked)} />{' '}
          Min hold
        </label>
        <label title="Average of the displayed trace in linear power; each update moves it 1/16 of the way (about one second at 15 updates/s).">
          <input
            type="checkbox"
            checked={averageOn}
            onChange={(e) => setAverageOn(e.target.checked)}
          />{' '}
          Average trace
        </label>
        <label title="Integrated power and 99% occupied bandwidth in the channel guide's band (the displayed span without a guide), corrected for the Hann window's 1.5-bin noise bandwidth. Use the Mean detector for average power; Peak reads high on noise.">
          <input type="checkbox" checked={powerOn} onChange={(e) => setPowerOn(e.target.checked)} />{' '}
          Channel power
        </label>
        <label title="How quickly persistence forgets: older spectra fade with this half-life.">
          Persistence{' '}
          <select
            aria-label="Persistence decay"
            value={String(halfLife)}
            onChange={(e) => setHalfLife(Number(e.target.value))}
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
            onChange={(e) => {
              setSmoothing(Number(e.target.value));
              averaged.current = [];
            }}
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
            onChange={(e) => setWaterfallFloor(Number(e.target.value))}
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
            onChange={(e) => setWaterfallRange(Number(e.target.value))}
          >
            {[20, 40, 60, 80, 100].map((n) => (
              <option key={n} value={n}>
                {n} dB
              </option>
            ))}
          </select>
        </label>
        <button
          className="text-button"
          onClick={() => {
            peaks.current = [];
            history.current = [];
            averaged.current = [];
            grid.current?.clear();
            mins.current = [];
            average.current = [];
            setTraceVersion((version) => version + 1);
          }}
        >
          Clear traces
        </button>
      </div>
      {mask && maskOpen && (
        <div className="spectrum-controls mask-controls" role="group" aria-label="Mask trigger">
          <span className="control-label">Mask trigger</span>
          <label title="Flat: one level across the displayed span. Learn: the Max hold trace plus a margin, across the sampled band.">
            Shape{' '}
            <select
              aria-label="Mask shape"
              value={maskShape}
              disabled={!!mask.config}
              onChange={(e) => setMaskShape(e.target.value as 'flat' | 'learn')}
            >
              <option value="flat">Flat · displayed span</option>
              <option value="learn">Learn from Max hold</option>
            </select>
          </label>
          {maskShape === 'flat' ? (
            <label>
              Level{' '}
              <input
                type="number"
                aria-label="Mask level dBFS"
                value={maskLevelDb}
                min={-200}
                max={50}
                step={1}
                disabled={!!mask.config}
                onChange={(e) => setMaskLevelDb(Number(e.target.value))}
              />{' '}
              dBFS
            </label>
          ) : (
            <label>
              Margin{' '}
              <input
                type="number"
                aria-label="Mask margin dB"
                value={maskMarginDb}
                min={0}
                max={60}
                step={1}
                disabled={!!mask.config}
                onChange={(e) => setMaskMarginDb(Number(e.target.value))}
              />{' '}
              dB
            </label>
          )}
          <label title="IQ kept before the window that crossed the mask.">
            Before{' '}
            <input
              type="number"
              aria-label="Mask pre-trigger ms"
              value={maskPre}
              min={0}
              max={MAX_MARGIN_MS}
              disabled={!!mask.config}
              onChange={(e) => setMaskPre(Number(e.target.value))}
            />{' '}
            ms
          </label>
          <label title="IQ kept after the window that crossed the mask. The trigger re-arms after it.">
            After{' '}
            <input
              type="number"
              aria-label="Mask post-trigger ms"
              value={maskPost}
              min={0}
              max={MAX_MARGIN_MS}
              disabled={!!mask.config}
              onChange={(e) => setMaskPost(Number(e.target.value))}
            />{' '}
            ms
          </label>
          <button
            className={`text-button ${mask.config ? 'active' : ''}`}
            aria-pressed={!!mask.config}
            disabled={!mask.config && !!mask.unavailable}
            title={mask.unavailable}
            onClick={() => {
              setMaskProblem(null);
              if (mask.config) return mask.onChange(null);
              try {
                for (const ms of [maskPre, maskPost])
                  if (!(ms >= 0 && ms <= MAX_MARGIN_MS))
                    throw new Error(`Before and after are 0 to ${MAX_MARGIN_MS} ms`);
                const points =
                  maskShape === 'flat'
                    ? flatMask(center - span / 2, center + span / 2, maskLevelDb)
                    : learnedMask(
                        hold ? peaks.current : [],
                        hardwareFrequency,
                        sampleRate,
                        maskMarginDb,
                      );
                mask.onChange({ points, preMs: maskPre, postMs: maskPost });
              } catch (e) {
                setMaskProblem((e as Error).message);
              }
            }}
          >
            {mask.config ? 'Disarm mask' : 'Arm mask'}
          </button>
          {(maskProblem ?? (mask.config ? mask.error : mask.unavailable)) && (
            <span className="mask-note" role="alert">
              {maskProblem ?? (mask.config ? mask.error : mask.unavailable)}
            </span>
          )}
        </div>
      )}
      <div className="spectrum-footer">
        <span>
          {selected && mode === 'demo'
            ? `${selected.channel === null ? 'Demo' : `Demo channel ${selected.channel}`} · selected frame #${selected.id}`
            : mode === 'live'
              ? `Native DSP${data?.transportContinuity === 'unverified' ? ' · transport continuity unverified' : ''} · ${data?.queueDroppedSamples.toLocaleString() ?? 0} dropped samples${data?.deviceShortfalls ? ` · ${data.deviceShortfalls.toLocaleString()} device overruns (samples lost before USB)` : ''}${data?.sourceGapSamples && data.samples ? ` · captures cover ${Math.round(100 * (1 - data.sourceGapSamples / data.samples))}% of air time` : ''} · ${data?.decodedFrames ?? 0} decoded${data?.lteSiFrames === undefined ? '' : ` · ${data.lteSiFrames} system info`}${data?.ltePagingFrames === undefined ? '' : ` · ${data.ltePagingFrames} paging`}${data?.lteSiQueueDrops ? ` · ${data.lteSiQueueDrops} broadcast scans skipped` : ''}${data?.wifiUnsupportedFrames ? ` · ${data.wifiUnsupportedFrames} 802.11ac/ax, HT40 or multi-stream frames not decoded` : ''}${data?.wifiUndecodedFrames ? ` · ${data.wifiUndecodedFrames} OFDM receptions undecodable` : ''} · ${data?.syncCandidates ?? 0} sync candidates · ${data?.crcFailures ?? 0} ${data?.decoder === 'gps' ? 'parity failures' : data?.decoder === 'lte' ? 'system-information CRC failures' : 'checksum failures'}`
              : 'Spectrum and packets share the tuned channel'}
        </span>
        <div className="color-scale">
          <span>{waterfallFloor}</span>
          <i />
          <span>{waterfallFloor + waterfallRange} dBFS</span>
        </div>
      </div>
    </section>
  );
}
