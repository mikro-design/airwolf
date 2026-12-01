// Peak-hold line over the average-power fill, emissions shaded (green when a
// decoder confirmed them). Each pixel column shows the strongest bin under it.
import { useEffect, useRef } from 'react';
import { mhz } from '../../lib/activity-report';
import type { Emission, OccupancyRange } from '../../lib/sweep';

export default function OccupancyStrip({
  range,
  emissions,
  confirmed,
  frames,
}: {
  range: OccupancyRange;
  emissions: Emission[];
  confirmed: Set<string>;
  frames: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const low = range.startHz,
    high = range.startHz + range.peak.length * range.binHz;
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ratio = window.devicePixelRatio || 1,
      w = Math.max(1, Math.round(el.clientWidth * ratio)),
      h = Math.max(1, Math.round(el.clientHeight * ratio));
    el.width = w;
    el.height = h;
    const g = el.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, w, h);
    const columns = (values: Float32Array) => {
      const out = new Float32Array(w).fill(NaN);
      for (let i = 0; i < values.length; i++) {
        if (Number.isNaN(values[i])) continue;
        const x = Math.min(w - 1, Math.floor((i / values.length) * w));
        out[x] = Number.isNaN(out[x]) ? values[i] : Math.max(out[x], values[i]);
      }
      return out;
    };
    const peak = columns(range.peak),
      mean = columns(range.mean);
    let top = -120,
      bottom = 0;
    for (let x = 0; x < w; x++) {
      if (!Number.isNaN(peak[x])) top = Math.max(top, peak[x]);
      if (!Number.isNaN(mean[x])) bottom = Math.min(bottom, mean[x]);
    }
    top += 3;
    bottom -= 3;
    const y = (db: number) => h - ((db - bottom) / Math.max(1, top - bottom)) * h;
    for (const e of emissions) {
      if (e.highHz < low || e.lowHz > high) continue;
      const x0 = ((e.lowHz - low) / (high - low)) * w,
        x1 = ((e.highHz - low) / (high - low)) * w;
      g.fillStyle = e.candidates.some((c) => confirmed.has(c.group))
        ? 'rgba(128, 196, 162, 0.28)'
        : 'rgba(233, 170, 105, 0.16)';
      g.fillRect(x0, 0, Math.max(ratio, x1 - x0), h);
    }
    g.fillStyle = 'rgba(124, 137, 149, 0.45)';
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x < w; x++) if (!Number.isNaN(mean[x])) g.lineTo(x, y(mean[x]));
    g.lineTo(w, h);
    g.fill();
    g.strokeStyle = '#e9aa69';
    g.lineWidth = ratio;
    g.beginPath();
    let pen = false;
    for (let x = 0; x < w; x++) {
      if (Number.isNaN(peak[x])) {
        pen = false;
        continue;
      }
      if (pen) g.lineTo(x, y(peak[x]));
      else g.moveTo(x, y(peak[x]));
      pen = true;
    }
    g.stroke();
  }, [range, emissions, confirmed, frames, low, high]);
  return (
    <figure className="discovery-strip">
      <canvas ref={canvas} aria-label={`Occupancy ${mhz(low)}–${mhz(high)} MHz`} role="img" />
      <figcaption>
        <span>{Math.round(low / 1e6)} MHz</span>
        <span>{Math.round(high / 1e6)} MHz</span>
      </figcaption>
    </figure>
  );
}
