// The spectrum and waterfall canvas with its readouts and marker table. The
// only part of the spectrum panel that renders for each live frame.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ChannelGuide } from '../../lib/wideband';
import type { SpectrumStore } from '../../lib/spectrum-store';
import type { SpectrumTraces } from '../../lib/spectrum-traces';
import { frequencyBin, snapToPeak, type SpectrumMarker } from '../../lib/spectrum-markers';
import {
  DrawCache,
  drawSpectrum,
  type DisplaySettings,
  type FrameInput,
  type FrameReadouts,
  type Viewport,
} from './draw';
import SpectrumMarkerTable from './SpectrumMarkerTable';

interface Props {
  store: SpectrumStore;
  traces: SpectrumTraces;
  mode: 'demo' | 'live' | 'import';
  running: boolean;
  collapsed: boolean;
  frequency: number;
  sampleRate: number;
  hardwareFrequency: number;
  viewport: Viewport;
  display: DisplaySettings;
  guide: ChannelGuide | null;
  maskPoints: [number, number][] | null;
  markers: SpectrumMarker[];
  activeMarker: number;
  setMarkers: (update: (list: SpectrumMarker[]) => SpectrumMarker[]) => void;
  setActiveMarker: (id: number) => void;
  placeMarker: (bin: number, move: boolean) => void;
  onTune: (frequency: number) => void;
  /** Move the view so its center is at this frequency (MHz). */
  onPan: (center: number) => void;
  /** Zoom one step in (+1) or out (-1) around a frequency (MHz). */
  onZoom: (step: 1 | -1, anchor: number) => void;
}

// Pointer travel (px) before a press becomes a drag rather than a click.
const DRAG_PX = 4;

const noReadouts: FrameReadouts = { power: '', cursor: '', readouts: [] };

export default function SpectrumPlot({
  store,
  traces,
  mode,
  running,
  collapsed,
  frequency,
  sampleRate,
  hardwareFrequency,
  viewport,
  display,
  guide,
  maskPoints,
  markers,
  activeMarker,
  setMarkers,
  setActiveMarker,
  placeMarker,
  onTune,
  onPan,
  onZoom,
}: Props) {
  const data = useSyncExternalStore(store.subscribe, store.get);
  const ref = useRef<HTMLCanvasElement>(null),
    cache = useRef<DrawCache | null>(null),
    hover = useRef<{ x: number; y: number } | null>(null),
    frame = useRef<Omit<FrameInput, 'now' | 'hover'> | null>(null),
    // Redraw at the next animation frame; restart also ends the demo's
    // 90 ms throttle so a change shows at once.
    control = useRef<{ redraw: () => void; restart: () => void } | null>(null),
    drag = useRef<{ x: number; center: number; moved: boolean } | null>(null),
    // The frequency under a canvas x position, from the last drawn view.
    at = (canvasX: number) => {
      const view = traces.drawn;
      if (!view || canvasX < view.left || canvasX > view.right) return null;
      return {
        frequency:
          view.center + ((canvasX - view.left) / (view.right - view.left) - 0.5) * view.span,
        width: view.right - view.left,
      };
    },
    zoomRef = useRef(onZoom);
  zoomRef.current = onZoom;
  const [shown, setShown] = useState(noReadouts),
    shownRef = useRef(noReadouts);
  const { center, span, cropStart, cropWidth } = viewport;
  const detector = display.detector;
  useEffect(() => {
    traces.reset();
  }, [traces, frequency, hardwareFrequency, sampleRate, mode, detector]);
  const animate = mode === 'demo' && running;
  useEffect(() => {
    if (collapsed) return;
    let raf = 0,
      last = 0;
    const canvas = ref.current!;
    const draw = (now: number) => {
      raf = 0;
      if (animate) raf = requestAnimationFrame(draw);
      if (animate && now - last < 90) return;
      last = now;
      if (!frame.current) return;
      const out = drawSpectrum(
        canvas,
        { ...frame.current, now, hover: hover.current },
        traces,
        (cache.current ??= new DrawCache()),
      );
      if (!out) return;
      // Readouts usually stay the same between frames; only a change renders.
      const old = shownRef.current;
      const readouts =
        JSON.stringify(old.readouts) === JSON.stringify(out.readouts) ? old.readouts : out.readouts;
      if (old.power === out.power && old.cursor === out.cursor && readouts === old.readouts) return;
      shownRef.current = { power: out.power, cursor: out.cursor, readouts };
      setShown(shownRef.current);
    };
    const redraw = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    control.current = {
      redraw,
      restart: () => {
        last = 0;
        redraw();
      },
    };
    raf = requestAnimationFrame(draw);
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      control.current = null;
    };
  }, [collapsed, animate, traces]);
  // A native listener: React's wheel handlers are passive and cannot stop the
  // page from scrolling while the spectrum zooms.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const wheel = (e: WheelEvent) => {
      const point = at(e.clientX - canvas.getBoundingClientRect().left);
      if (!point || !e.deltaY) return;
      e.preventDefault();
      zoomRef.current(e.deltaY < 0 ? 1 : -1, point.frequency);
    };
    canvas.addEventListener('wheel', wheel, { passive: false });
    return () => canvas.removeEventListener('wheel', wheel);
  }, [traces]);
  useEffect(() => {
    frame.current = {
      mode,
      running,
      data,
      frequency,
      sampleRate,
      hardwareFrequency,
      viewport: { center, span, cropStart, cropWidth },
      display,
      guide,
      markers,
      activeMarker,
      maskPoints,
    };
    control.current?.restart();
  }, [
    mode,
    running,
    collapsed,
    data,
    frequency,
    sampleRate,
    hardwareFrequency,
    center,
    span,
    cropStart,
    cropWidth,
    display,
    guide,
    markers,
    activeMarker,
    maskPoints,
  ]);
  return (
    <div className="spectrum-plot">
      {/* Over the plot, so readouts never change the layout. */}
      <div className="spectrum-readouts">
        {shown.power && (
          <span className="spectrum-power" aria-label="Channel power readout">
            {shown.power}
          </span>
        )}
        {shown.cursor && (
          <span className="spectrum-cursor" aria-label="Cursor readout">
            {shown.cursor}
          </span>
        )}
      </div>
      <canvas
        ref={ref}
        aria-label="FFT spectrum and waterfall plot. Drag to pan, wheel to zoom, click to change center frequency; right-click to place a marker."
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          drag.current = { x: e.clientX, center, moved: false };
        }}
        onPointerUp={() => {
          // A drag ends at the click that follows; a press without movement
          // is an ordinary click.
          if (!drag.current?.moved) drag.current = null;
        }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          hover.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
          const d = drag.current;
          if (d && e.buttons & 1) {
            const dx = e.clientX - d.x;
            if (!d.moved && Math.abs(dx) < DRAG_PX) return;
            const width = traces.drawn ? traces.drawn.right - traces.drawn.left : rect.width;
            if (!d.moved) e.currentTarget.style.cursor = 'grabbing';
            d.moved = true;
            onPan(d.center - (dx / width) * span);
          }
          control.current?.redraw();
        }}
        onMouseLeave={(e) => {
          hover.current = null;
          if (drag.current?.moved) e.currentTarget.style.cursor = '';
          drag.current = null;
          control.current?.redraw();
        }}
        onContextMenu={(e) => {
          const view = traces.drawn;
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
          // The end of a drag is not a click: panning never retunes.
          if (drag.current?.moved) {
            e.currentTarget.style.cursor = '';
            drag.current = null;
            return;
          }
          drag.current = null;
          const rect = e.currentTarget.getBoundingClientRect();
          const point = at(e.clientX - rect.left);
          if (point) onTune(Math.round(point.frequency * 1000) / 1000);
        }}
      />
      {shown.readouts.length > 0 && (
        <SpectrumMarkerTable
          readouts={shown.readouts}
          activeMarker={activeMarker}
          display={display}
          onSelect={setActiveMarker}
          onClear={() => setMarkers(() => [])}
          onRemove={(id) => setMarkers((list) => list.filter((m) => m.id !== id))}
        />
      )}
    </div>
  );
}
