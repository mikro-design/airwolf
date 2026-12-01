// What is drawn over the spectrum and waterfall: the tuning and channel
// guides, channel power, the armed mask, markers and the pointer readout.
import type { ChannelGuide } from '../../lib/wideband';
import { frequencyBin, strongestBin } from '../../lib/spectrum-markers';
import { maskLevel } from '../../lib/mask';
import { channelPower } from '../../lib/channel-power';
import { channelPowerText, levelBandInset, levelBandTop } from '../../lib/spectrum-view';
import type { SpectrumTraces } from '../../lib/spectrum-traces';
import type { FrameInput, Plot } from './draw';

const markerColor = '#8fd3ff',
  activeMarkerColor = '#d6f1ff';

/** The tuned frequency and the channel guide's spacing and deviation lines. */
export function drawGuides(
  { ctx, left, right, plotH, bottom, center, span }: Plot,
  frequency: number,
  guide: ChannelGuide | null,
) {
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
}

/**
 * Channel power over the channel guide's band (the displayed span when
 * there is no guide), from the displayed trace. Returns its readout.
 */
export function drawChannelPower(
  { ctx, plotH, center, span, xOf }: Plot,
  bins: number[],
  input: FrameInput,
) {
  const { guide, frequency, hardwareFrequency, sampleRate } = input;
  const half = guide ? guide.spacingMHz / 2 : span / 2,
    mid = guide ? frequency : center,
    result = channelPower(bins, hardwareFrequency, sampleRate, mid - half, mid + half);
  if (!result) return '';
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
  return channelPowerText(result, input.display.detector);
}

/** The armed mask, where it lies inside the view. */
export function drawMask(
  { ctx, left, right, center, span, yOf }: Plot,
  points: [number, number][],
) {
  ctx.strokeStyle = '#ff7a6ccc';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  let drawing = false;
  for (let x = left; x <= right; x += 2) {
    const level = maskLevel(points, center + ((x - left) / (right - left) - 0.5) * span);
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

export function drawMarkers(
  { ctx, right, bottom, center, span, xOf, yOf }: Plot,
  bins: number[],
  { markers, activeMarker, hardwareFrequency, sampleRate }: FrameInput,
) {
  for (const m of markers) {
    const i = frequencyBin(m.frequency, bins.length, hardwareFrequency, sampleRate);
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
}

/**
 * The pointer line and its readout: frequency and level on the spectrum; on
 * the waterfall also how long ago that row was received.
 */
export function drawHover(
  { ctx, left, right, top, bottom, plotH, center, span, reference, range }: Plot,
  at: { x: number; y: number },
  traces: SpectrumTraces,
  bins: number[],
  rows: number,
  { now, hardwareFrequency: lo, sampleRate }: FrameInput,
) {
  if (!(at.x >= left && at.x <= right && at.y <= bottom)) return '';
  const n = bins.length,
    bandTop = levelBandTop,
    bandHeight = plotH - levelBandInset;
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
  let text = '';
  if (at.y < top && i >= 0) {
    text = `${f.toFixed(3)} MHz · ${bins[strongestAt(bins)].toFixed(1)} dBFS`;
    // With persistence: how often the level under the pointer was seen.
    const g = traces.grid;
    if (g && at.y >= bandTop && at.y < bandTop + bandHeight) {
      const column = Math.floor(((at.x - left) / (right - left)) * g.columns),
        row = Math.floor(((at.y - bandTop) / bandHeight) * g.rows),
        level = reference - ((row + 0.5) / g.rows) * range,
        percent = 100 * g.share(column, row);
      text += ` · ${level.toFixed(0)} dBFS seen ${percent < 1 && percent > 0 ? '<1' : percent.toFixed(0)}%`;
    }
  } else if (at.y >= top && i >= 0) {
    const row = Math.min(rows - 1, Math.floor(((at.y - top) / (bottom - top)) * rows)),
      values = traces.history[row],
      when = traces.historyTimes[row];
    // Rows not yet received show only the frequency.
    text = `${f.toFixed(3)} MHz`;
    if (values?.length === n)
      text = `${f.toFixed(3)} MHz · ${values[strongestAt(values)].toFixed(1)} dBFS${when === undefined ? '' : ` · ${((now - when) / 1000).toFixed(1)} s ago`}`;
  }
  return text;
}
