// Draws one spectrum and waterfall frame onto the plot canvas. Called from
// requestAnimationFrame for each live frame, demo tick, resize and hover.
import type { SpectrumData } from '../../lib/types';
import type { ChannelGuide } from '../../lib/wideband';
import { smoothSpectrum, spectrumPixels, syntheticSpectrum } from '../../lib/spectrum';
import {
  markerReadouts,
  type MarkerReadout,
  type SpectrumMarker,
} from '../../lib/spectrum-markers';
import { PersistenceGrid } from '../../lib/persistence';
import { averageTrace } from '../../lib/channel-power';
import {
  levelBandInset,
  levelBandTop,
  levelY,
  visibleBins,
  waterfallPixel,
} from '../../lib/spectrum-view';
import { waterfallRows, type SpectrumTraces } from '../../lib/spectrum-traces';
import { drawChannelPower, drawGuides, drawHover, drawMarkers, drawMask } from './overlays';

/** The display settings the toolbar and Display settings row control. */
export interface DisplaySettings {
  detector: 'peak' | 'mean';
  hold: boolean;
  reference: number;
  range: number;
  zoom: number | 'capture';
  smoothing: number;
  waterfallFloor: number;
  waterfallRange: number;
  minHold: boolean;
  averageOn: boolean;
  powerOn: boolean;
  persistence: boolean;
  halfLife: number;
  /** Bumped by Clear traces so the waterfall redraws. */
  traceVersion: number;
}

export interface Viewport {
  span: number;
  center: number;
  cropStart: number;
  cropWidth: number;
}

export interface FrameInput {
  now: number;
  mode: 'demo' | 'live' | 'import';
  running: boolean;
  data: SpectrumData | null;
  frequency: number;
  sampleRate: number;
  hardwareFrequency: number;
  viewport: Viewport;
  display: DisplaySettings;
  guide: ChannelGuide | null;
  markers: SpectrumMarker[];
  activeMarker: number;
  maskPoints: [number, number][] | null;
  hover: { x: number; y: number } | null;
}

/** What the readouts over the plot show after a draw. */
export interface FrameReadouts {
  power: string;
  cursor: string;
  readouts: MarkerReadout[];
}

// Waterfall pixels outside the sampled band (#101317, the panel background).
const noData = [16, 19, 23, 255];

/** The plot's layout in CSS pixels and its frequency and level axes. */
export interface Plot extends Viewport {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** Height of the spectrum above the waterfall. */
  plotH: number;
  left: number;
  right: number;
  /** The waterfall's top and bottom. */
  top: number;
  bottom: number;
  reference: number;
  range: number;
  xOf(f: number): number;
  yOf(db: number): number;
}

/**
 * Canvases and pixel buffers kept between frames, so a frame allocates
 * nothing it can reuse.
 */
export class DrawCache {
  waterfall: HTMLCanvasElement | null = null;
  waterfallKey = '';
  waterfallRow: number[] | null = null;
  private waterfallLine: ImageData | null = null;
  gridCanvas: HTMLCanvasElement | null = null;
  private gridImage: ImageData | null = null;
  private fill: { ctx: CanvasRenderingContext2D; plotH: number; gradient: CanvasGradient } | null =
    null;

  /** A one-row image for the newest waterfall row. */
  line(bitmap: CanvasRenderingContext2D, columns: number) {
    if (this.waterfallLine?.width !== columns)
      this.waterfallLine = bitmap.createImageData(columns, 1);
    return this.waterfallLine;
  }

  persistenceImage(columns: number, rows: number) {
    if (this.gridImage?.width !== columns || this.gridImage.height !== rows)
      this.gridImage = new ImageData(columns, rows);
    return this.gridImage;
  }

  /** The amber fill under the trace; a gradient depends only on the plot height. */
  traceFill(ctx: CanvasRenderingContext2D, plotH: number) {
    if (this.fill?.ctx !== ctx || this.fill.plotH !== plotH) {
      const gradient = ctx.createLinearGradient(0, 0, 0, plotH);
      gradient.addColorStop(0, '#c888363b');
      gradient.addColorStop(1, '#c8883603');
      this.fill = { ctx, plotH, gradient };
    }
    return this.fill.gradient;
  }
}

/**
 * Draw a frame. Returns the readouts to show, or null when nothing was
 * measured (canvas too small, or a message instead of a spectrum).
 */
export function drawSpectrum(
  canvas: HTMLCanvasElement,
  input: FrameInput,
  traces: SpectrumTraces,
  cache: DrawCache,
): FrameReadouts | null {
  const { now, mode, running, data, sampleRate, hardwareFrequency } = input;
  const { detector, hold, smoothing, minHold, averageOn, persistence } = input.display;
  const rect = canvas.getBoundingClientRect(),
    dpr = window.devicePixelRatio || 1;
  if (rect.width < 20 || rect.height < 20) return null;
  if (
    canvas.width !== Math.floor(rect.width * dpr) ||
    canvas.height !== Math.floor(rect.height * dpr)
  ) {
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const plot = layout(ctx, rect.width, rect.height, input);
  drawAxes(plot);
  if (mode === 'import' || (mode === 'live' && !data)) {
    drawMessage(
      plot,
      mode === 'import'
        ? 'Packet capture has no IQ data. Spectrum unavailable.'
        : running
          ? 'Applying receiver settings…'
          : 'Start the receiver to view incoming IQ.',
    );
    ctx.textAlign = 'left';
    return null;
  }
  if (running) traces.tick++;
  if (mode === 'live' && detector === 'mean' && !data?.meanBins) {
    drawMessage(plot, 'Mean power unavailable from this receiver.');
    return null;
  }
  // Take in the new spectrum, if there is one.
  const t = traces.tick;
  const rawBins =
    mode === 'live' && data
      ? detector === 'mean'
        ? data.meanBins!
        : data.bins
      : syntheticSpectrum(t);
  const fresh = mode === 'demo' ? running : data !== traces.lastData;
  if (fresh || !traces.averaged.length)
    traces.averaged = smoothSpectrum(traces.averaged, rawBins, smoothing);
  const bins = traces.averaged;
  if (!traces.history.length && mode === 'demo') {
    traces.history = Array.from({ length: waterfallRows }, (_, i) => syntheticSpectrum(t - i));
    traces.historyTimes = traces.history.map((_, i) => now - i * 90);
  }
  const newFrame = (mode === 'demo' && running) || (mode === 'live' && data !== traces.lastData);
  if (newFrame) {
    traces.push(rawBins, now);
    traces.lastData = data;
  }
  if (!traces.history.length) {
    traces.history = [bins];
    traces.historyTimes = [now];
  }
  updateHeldTraces(traces, bins, newFrame, hold, minHold, averageOn);
  // Draw, back to front.
  if (persistence)
    drawPersistence(plot, traces, cache, rawBins, newFrame, now, input.display.halfLife);
  else traces.grid = null;
  drawTraces(plot, traces, cache, bins, input.display);
  const rows = drawWaterfall(plot, traces, cache, input.display);
  ctx.fillStyle = '#71808a';
  ctx.fillText('now', 4, plot.top + 9);
  ctx.fillText('older', 3, plot.bottom - 3);
  drawGuides(plot, input.frequency, input.guide);
  // Bins are FFT-shifted around the hardware LO; the plot maps a frequency
  // to x through the displayed center and span.
  const n = bins.length,
    lo = hardwareFrequency;
  traces.drawn = {
    bins,
    held: hold ? traces.peaks : null,
    lo,
    rate: sampleRate,
    center: plot.center,
    span: plot.span,
    left: plot.left,
    right: plot.right,
    plotH: plot.plotH,
    top: plot.top,
    bottom: plot.bottom,
    rows,
    ...visibleBins(n, plot.cropStart, plot.cropWidth),
  };
  const power = input.display.powerOn ? drawChannelPower(plot, bins, input) : '';
  if (input.maskPoints) drawMask(plot, input.maskPoints);
  drawMarkers(plot, bins, input);
  const readouts = markerReadouts(input.markers, bins, hold ? traces.peaks : null, lo, sampleRate, {
    min: minHold ? traces.mins : null,
    average: averageOn ? traces.average : null,
  });
  const cursor = input.hover ? drawHover(plot, input.hover, traces, bins, rows, input) : '';
  return { power, cursor, readouts };
}

function layout(ctx: CanvasRenderingContext2D, w: number, h: number, input: FrameInput): Plot {
  const { center, span } = input.viewport;
  const { reference, range } = input.display;
  const plotH = h * 0.48,
    left = 45,
    right = w - 15;
  return {
    ...input.viewport,
    ctx,
    w,
    h,
    plotH,
    left,
    right,
    top: plotH + 7,
    bottom: h - 23,
    reference,
    range,
    xOf: (f) => left + (right - left) * (0.5 + (f - center) / span),
    yOf: (db) => levelY(db, reference, range, plotH),
  };
}

/**
 * Every how many of the five level grid lines carries a label, so 11 px labels
 * never overlap when the spectrum is short: 1 (all), 2 (lines 1, 3 and 5),
 * 4 (top and bottom) or 5 (the top line only).
 */
export function levelLabelStep(plotH: number) {
  const spacing = (plotH - 22) / 4;
  return spacing >= 13 ? 1 : spacing >= 6.5 ? 2 : spacing >= 3.25 ? 4 : 5;
}

/** Background, level and frequency grid with their labels. */
function drawAxes({ ctx, w, h, plotH, left, right, reference, range, center, span }: Plot) {
  ctx.fillStyle = '#10151a';
  ctx.fillRect(0, 0, w, h);
  ctx.font = '11px ui-monospace, monospace';
  const levelStep = levelLabelStep(plotH);
  for (let i = 0; i < 5; i++) {
    const y = 12 + (i * (plotH - 22)) / 4;
    ctx.strokeStyle = '#242c33';
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    if (i % levelStep) continue;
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
}

/** A centred message instead of a spectrum. */
function drawMessage({ ctx, w, h }: Plot, text: string) {
  ctx.fillStyle = '#8f9ca6';
  ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, h / 2);
}

/**
 * Max hold every draw; min hold and the average trace once per received
 * spectrum. They follow the displayed trace and are updated in place.
 */
function updateHeldTraces(
  traces: SpectrumTraces,
  bins: number[],
  newFrame: boolean,
  hold: boolean,
  minHold: boolean,
  averageOn: boolean,
) {
  if (hold) {
    const peaks = traces.peaks;
    if (peaks.length === bins.length && peaks !== bins)
      for (let i = 0; i < bins.length; i++) peaks[i] = Math.max(bins[i], peaks[i]);
    else traces.peaks = bins.map((v, i) => Math.max(v, peaks[i] ?? -120));
  } else traces.peaks = [];
  if (minHold) {
    const mins = traces.mins;
    if (mins.length !== bins.length)
      traces.mins = bins.map((v, i) => Math.min(v, mins[i] ?? Infinity));
    else if (newFrame) for (let i = 0; i < bins.length; i++) mins[i] = Math.min(bins[i], mins[i]);
  } else traces.mins = [];
  if (averageOn) {
    if (newFrame || traces.average.length !== bins.length)
      traces.average = averageTrace(traces.average, bins);
  } else traces.average = [];
}

/**
 * Persistence: how often each level was seen at each frequency, drawn under
 * the traces in the spectrum's level band.
 */
function drawPersistence(
  { ctx, left, right, plotH, cropStart, cropWidth, reference, range }: Plot,
  traces: SpectrumTraces,
  cache: DrawCache,
  rawBins: number[],
  newFrame: boolean,
  now: number,
  halfLife: number,
) {
  const bandHeight = plotH - levelBandInset;
  const gridColumns = Math.max(1, Math.min(1024, Math.floor(right - left))),
    gridRows = Math.max(1, Math.min(256, Math.floor(bandHeight))),
    view = { cropStart, cropWidth, reference, range };
  // A new grid (first frame, resize, zoom or level axis change) starts
  // from the current spectrum.
  let addFrame = newFrame;
  if (!traces.grid?.matches(gridColumns, gridRows, view)) {
    traces.grid = new PersistenceGrid(gridColumns, gridRows, view);
    addFrame = true;
  }
  if (addFrame) traces.grid.add(rawBins, now, halfLife);
  const gridCanvas = (cache.gridCanvas ??= document.createElement('canvas'));
  if (gridCanvas.width !== gridColumns || gridCanvas.height !== gridRows) {
    gridCanvas.width = gridColumns;
    gridCanvas.height = gridRows;
  }
  const image = cache.persistenceImage(gridColumns, gridRows);
  traces.grid.pixels(image.data);
  gridCanvas.getContext('2d')!.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(gridCanvas, left, levelBandTop, right - left, bandHeight);
}

/** Max hold, min hold, average and the live trace with its fill. */
function drawTraces(
  plot: Plot,
  traces: SpectrumTraces,
  cache: DrawCache,
  bins: number[],
  { hold, minHold, averageOn, persistence }: DisplaySettings,
) {
  const { ctx, left, right, plotH, cropStart, cropWidth, yOf } = plot;
  const path = (values: number[]) => {
    ctx.beginPath();
    const { first, last: end } = visibleBins(values.length, cropStart, cropWidth);
    for (let i = first; i <= end; i++) {
      const x = left + ((right - left) * (i / values.length - cropStart)) / cropWidth,
        y = yOf(values[i]);
      if (i === first) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  };
  if (hold) {
    path(traces.peaks);
    ctx.strokeStyle = '#667b80';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  if (minHold && traces.mins.length) {
    path(traces.mins);
    ctx.strokeStyle = '#5f86b0';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  if (averageOn && traces.average.length) {
    path(traces.average);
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
    ctx.fillStyle = cache.traceFill(ctx, plotH);
    ctx.fill();
  }
}

/**
 * Draw the waterfall under the spectrum. Rows are rendered into a small
 * bitmap, one pixel per column, and only the newest row when the rest just
 * shifted down. Returns the number of rows.
 */
function drawWaterfall(
  { ctx, left, right, top, bottom, cropStart, cropWidth }: Plot,
  traces: SpectrumTraces,
  cache: DrawCache,
  { detector, waterfallFloor, waterfallRange, traceVersion }: DisplaySettings,
) {
  if (!cache.waterfall) {
    cache.waterfall = document.createElement('canvas');
    cache.waterfall.width = 256;
    cache.waterfall.height = waterfallRows;
  }
  const columns = Math.max(1, Math.min(256, Math.floor(right - left)));
  const rows = Math.max(1, Math.min(waterfallRows, Math.floor(bottom - top)));
  if (cache.waterfall.width !== columns || cache.waterfall.height !== rows) {
    cache.waterfall.width = columns;
    cache.waterfall.height = rows;
  }
  const bitmap = cache.waterfall.getContext('2d')!;
  const key = `${detector}/${cropStart}/${cropWidth}/${waterfallFloor}/${waterfallRange}/${traceVersion}/${columns}/${rows}`;
  const history = traces.history;
  if (cache.waterfallKey !== key || cache.waterfallRow !== history[0]) {
    const shift = cache.waterfallKey === key && cache.waterfallRow === history[1];
    if (shift) bitmap.drawImage(cache.waterfall, 0, 0, columns, rows - 1, 0, 1, columns, rows - 1);
    const pixels = shift ? cache.line(bitmap, columns) : bitmap.createImageData(columns, rows);
    for (let row = 0; row < pixels.height; row++) {
      const values = history[row];
      if (!values) continue;
      const powers = spectrumPixels(values, cropStart, cropWidth, columns, detector);
      for (let col = 0; col < columns; col++) {
        const offset = (row * columns + col) * 4;
        // Beyond the sampled band: the plot background, not a level.
        if (Number.isNaN(powers[col])) {
          pixels.data.set(noData, offset);
          continue;
        }
        waterfallPixel(
          pixels.data,
          offset,
          Math.max(0, Math.min(1, (powers[col] - waterfallFloor) / waterfallRange)),
        );
      }
    }
    bitmap.putImageData(pixels, 0, 0);
    cache.waterfallKey = key;
    cache.waterfallRow = history[0];
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(cache.waterfall, left, top, right - left, bottom - top);
  return rows;
}
