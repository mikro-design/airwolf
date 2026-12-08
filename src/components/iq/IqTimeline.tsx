// The selected take's timeline: zoom and lane tools, the I/Q tracks, frame
// lanes, RF activity and spectrogram, selection dragging, panning and the
// frame and activity pickers.
import { useMemo, useRef, useState, type RefObject } from 'react';
import { Maximize2, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import type { Frame, IqOverview, IqTake } from '../../lib/types';
import { iqLane } from '../../lib/iq';
import { clampSample, sampleAtFraction, type Span } from '../../lib/iq-selection';
import type { IqSelection } from '../../hooks/useIqSelection';
import IqWaveform from '../IqWaveform';

export default function IqTimeline({
  take,
  sel,
  packets,
  plot,
  plotError,
  auto,
  onAuto,
  group,
  onGroup,
  snap,
  onSnap,
  busy,
  onRemove,
  onClear,
  timeline,
}: {
  take: IqTake;
  sel: IqSelection;
  /** The take's captured frames. */
  packets: Frame[];
  plot: IqOverview | null;
  plotError: string;
  auto: boolean;
  onAuto(auto: boolean): void;
  /** Lanes by source, or one per frame. */
  group: string;
  onGroup(group: string): void;
  /** Snap selection edges to frame edges. */
  snap: boolean;
  onSnap(snap: boolean): void;
  busy: boolean;
  onRemove(): void;
  /** Escape: drop the selection and its replay. */
  onClear(): void;
  timeline: RefObject<HTMLDivElement | null>;
}) {
  // The I and Q traces share one amplitude scale, shown with their labels.
  const [scale, setScale] = useState<number | null>(null);
  const scaleText = plot && scale !== null ? `±${scale.toFixed(3)} FS${auto ? ' · auto' : ''}` : '';
  const { selection, setSelection, view, setView, explicit, setExplicit } = sel;
  const { selectedPacket, setSelectedPacket, selectedActivity, setSelectedActivity } = sel;
  const { setDragging, selectPacket, selectRange, edge, zoom } = sel;
  const drag = useRef<{
    mode: 'new' | 'start' | 'end' | 'move';
    at: number;
    selection: Span;
  } | null>(null);
  // Selection drags re-render on every pointer move; keep per-packet scans memoized.
  const { lanes, clips } = useMemo(() => {
    const grouped = new Map<string, { frame: (typeof packets)[number]; index: number }[]>();
    let clips = 0;
    packets.forEach((frame, index) => {
      if (frame.endSample! <= view[0] || frame.firstSample! >= view[1]) return;
      if (++clips > 256) return;
      const key = group === 'frame' ? `#${index + 1} ${frame.type}` : iqLane(frame);
      const lane = grouped.get(key) ?? [];
      lane.push({ frame, index });
      grouped.set(key, lane);
    });
    return { lanes: [...grouped.entries()], clips };
  }, [packets, view, group]);
  const visibleLanes = lanes.slice(0, 64);
  const activity = useMemo(
    () =>
      plot?.activity.filter(
        (region) =>
          !take?.packets.some(
            (p) => p.firstSample < region.endSample && p.endSample > region.firstSample,
          ),
      ) ?? [],
    [plot, take],
  );
  const position = (n: number) => ((n - view[0]) * 100) / (view[1] - view[0]);
  const clipStyle = (first: number, end: number) => ({
    left: `${Math.max(0, position(first))}%`,
    width: `${Math.max(0, Math.min(100, position(end)) - Math.max(0, position(first)))}%`,
  });
  function sampleAt(clientX: number) {
    const r = timeline.current!.getBoundingClientRect();
    return sampleAtFraction(
      view,
      (clientX - r.left) / r.width,
      r.width,
      snap ? (take?.packets ?? []) : null,
    );
  }
  return (
    <>
      <div className="iq-tools">
        <label>
          Lanes{' '}
          <select
            aria-label="IQ lane grouping"
            value={group}
            onChange={(e) => onGroup(e.target.value)}
          >
            <option value="source">By source</option>
            <option value="frame">Per frame</option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={snap} onChange={(e) => onSnap(e.target.checked)} /> Snap
          to frames
        </label>
        <button className="button" aria-label="Zoom in IQ" onClick={() => zoom(0.5)}>
          <ZoomIn size={14} />
        </button>
        <button className="button" aria-label="Zoom out IQ" onClick={() => zoom(2)}>
          <ZoomOut size={14} />
        </button>
        <button className="button" disabled={!explicit} onClick={() => setView([...selection])}>
          Zoom selection
        </button>
        <button className="button" onClick={() => setView([0, take.samples])}>
          <Maximize2 size={12} /> Fit take
        </button>
        <button className="button" aria-label="Remove IQ take" disabled={busy} onClick={onRemove}>
          <Trash2 size={13} />
        </button>
      </div>
      <div className="iq-arrangement">
        <div className="iq-track-labels">
          <div className="iq-ruler-label">TIME / ms</div>
          <div>
            <b>I · In-phase</b>
            <small>Original samples</small>
            {scaleText && <small>{scaleText}</small>}
          </div>
          <div>
            <b>Q · Quadrature</b>
            <small>Original samples</small>
            {scaleText && <small>{scaleText}</small>}
          </div>
          <div className="iq-lane-labels">
            {visibleLanes.map(([key, frames]) => (
              <div key={key} title={key}>
                <b>{key}</b>
                <small>
                  {frames.length}{' '}
                  {group === 'frame'
                    ? frames[0].frame.protocol.toUpperCase()
                    : frames.length === 1
                      ? 'frame'
                      : 'frames'}
                </small>
              </div>
            ))}
            <div>
              <b>RF activity</b>
              <small>No frame recovered</small>
            </div>
          </div>
          <div className="iq-spectrum-label">
            <b>Spectrogram</b>
            <small>
              {(take.centerFrequencyHz / 1e6).toFixed(3)} MHz LO
              <br />±{take.sampleRateHz / 2e6} MHz
              <br />
              Peak dBFS/bin
            </small>
          </div>
        </div>
        <div
          className="iq-timeline"
          ref={timeline}
          aria-label="IQ timeline"
          aria-busy={!plot && !plotError}
          onPointerDown={(e) => {
            if (e.button !== 0 || (e.target as HTMLElement).closest('.iq-packet')) return;
            const el = e.target as HTMLElement;
            const mode = (el.dataset.edge || (e.shiftKey ? 'move' : 'new')) as
              'new' | 'start' | 'end' | 'move';
            const at = sampleAt(e.clientX);
            drag.current = { mode, at, selection: [...selection] };
            setDragging(true);
            setExplicit(true);
            if (mode === 'new') {
              setSelectedPacket(null);
              setSelection([Math.min(at, take.samples - 1), Math.min(at + 1, take.samples)]);
            }
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const at = sampleAt(e.clientX);
            if (d.mode === 'start') edge(0, at);
            else if (d.mode === 'end') edge(1, at);
            else if (d.mode === 'move') {
              const first = clampSample(
                d.selection[0] + at - d.at,
                0,
                take.samples - (d.selection[1] - d.selection[0]),
              );
              setSelection([first, first + d.selection[1] - d.selection[0]]);
            } else {
              const first = Math.min(d.at, at, take.samples - 1);
              setSelection([first, Math.max(first + 1, d.at, at)]);
            }
          }}
          onPointerUp={(e) => {
            drag.current = null;
            setDragging(false);
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            setDragging(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClear();
          }}
        >
          <div className="iq-time-axis">
            {[0, 0.25, 0.5, 0.75, 1].map((t) => (
              <span key={t}>
                {(((view[0] + (view[1] - view[0]) * t) * 1000) / take.sampleRateHz).toFixed(3)}
              </span>
            ))}
          </div>
          <IqWaveform overview={plot} mode="i" auto={auto} onScale={setScale} />
          <IqWaveform overview={plot} mode="q" auto={auto} onScale={setScale} />
          <div className="iq-lanes">
            {visibleLanes.map(([key, frames]) => (
              <div className="iq-lane" key={key}>
                {frames.slice(0, 512).map(({ frame, index }) => (
                  <button
                    key={index}
                    className={`iq-packet ${frame.integrity} ${selectedPacket === index ? 'selected' : ''}`}
                    style={clipStyle(frame.firstSample!, frame.endSample!)}
                    aria-label={`IQ frame ${index + 1}: ${frame.type}`}
                    title={`#${index + 1} · ${frame.type} · ${frame.bytes.length} B · ${frame.integrity}`}
                    onClick={() => selectPacket(index)}
                  >
                    <span>
                      #{index + 1} {frame.type}
                    </span>
                    <IqWaveform
                      overview={plot}
                      mode="thumb"
                      first={Math.max(view[0], frame.firstSample!)}
                      end={Math.min(view[1], frame.endSample!)}
                    />
                    <small>
                      {frame.bytes.length} B ·{' '}
                      {frame.integrity === 'valid'
                        ? `${frame.protocol === 'gps' ? 'Parity' : 'CRC'} ✓`
                        : frame.integrity === 'invalid'
                          ? `${frame.protocol === 'gps' ? 'Parity' : 'CRC'} ✕`
                          : 'unchecked'}
                    </small>
                  </button>
                ))}
              </div>
            ))}
            <div className="iq-lane iq-activity-lane">
              {activity.slice(0, 128).map((r, i) => (
                <button
                  key={i}
                  className="iq-packet activity"
                  style={clipStyle(r.firstSample, r.endSample)}
                  aria-label={`Select RF activity ${i + 1}`}
                  title="Energy detected; no frame annotation in this interval"
                  onClick={() => selectRange(r.firstSample, r.endSample)}
                >
                  <span>RF burst</span>
                  <IqWaveform
                    overview={plot}
                    mode="thumb"
                    first={r.firstSample}
                    end={r.endSample}
                  />
                </button>
              ))}
            </div>
          </div>
          <IqWaveform overview={plot} mode="spectrum" />
          {explicit && (
            <>
              <div className="iq-selection" style={clipStyle(...selection)} />
              {(['start', 'end'] as const).map(
                (name, i) =>
                  position(selection[i]) >= 0 &&
                  position(selection[i]) <= 100 && (
                    <button
                      key={name}
                      className={`iq-handle ${name}`}
                      data-edge={name}
                      aria-label={`Selection ${name}`}
                      role="slider"
                      aria-valuemin={i === 0 ? 0 : selection[0] + 1}
                      aria-valuemax={i === 0 ? selection[1] - 1 : take.samples}
                      aria-valuenow={selection[i]}
                      style={{ left: `${position(selection[i])}%` }}
                      onKeyDown={(e) => {
                        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                          e.preventDefault();
                          edge(
                            i as 0 | 1,
                            selection[i] +
                              (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 100 : 1),
                          );
                        }
                      }}
                    >
                      <span>{i === 0 ? 'IN' : 'OUT'}</span>
                    </button>
                  ),
              )}
            </>
          )}
          {!plot && !plotError && <div className="iq-loading">Reading original IQ…</div>}
        </div>
      </div>
      <input
        className="iq-pan"
        type="range"
        aria-label="IQ timeline position"
        min="0"
        max={take.samples - (view[1] - view[0])}
        value={view[0]}
        disabled={view[1] - view[0] === take.samples}
        onChange={(e) => {
          const first = Number(e.target.value);
          setView([first, first + view[1] - view[0]]);
        }}
      />
      <div className="iq-pickers">
        <label>
          Frame{' '}
          <select
            aria-label="IQ packet"
            value={selectedPacket ?? ''}
            disabled={!packets.length}
            onChange={(e) => selectPacket(Number(e.target.value))}
          >
            <option value="" disabled>
              Select a frame…
            </option>
            {packets.map((p, i) => (
              <option key={i} value={i}>
                #{i + 1} · {p.type} · {p.bytes.length} B
              </option>
            ))}
          </select>
        </label>
        <label>
          RF{' '}
          <select
            aria-label="IQ RF activity"
            value={selectedActivity}
            disabled={!plot?.activity.length}
            onChange={(e) => {
              setSelectedActivity(e.target.value);
              const r = plot?.activity[Number(e.target.value)];
              if (r) selectRange(r.firstSample, r.endSample);
            }}
          >
            <option value="" disabled>
              Select activity…
            </option>
            {plot?.activity.map((r, i) => (
              <option key={i} value={i}>
                #{i + 1} · {((r.firstSample * 1000) / take.sampleRateHz).toFixed(3)} ms
              </option>
            ))}
          </select>
        </label>
        <button
          className="text-button"
          aria-label="Auto scale I/Q amplitude"
          aria-pressed={auto}
          onClick={() => onAuto(!auto)}
        >
          Amplitude: {auto ? 'Auto' : 'Full scale'}
        </button>
      </div>
      {clips > 256 && (
        <p className="iq-details">
          Showing the first 256 clips in this view. Zoom in or use the frame picker for more.
        </p>
      )}
      {lanes.length > 64 && (
        <p className="iq-details">
          Showing 64 of {lanes.length} lanes. Zoom in or use the frame picker to reach another
          frame.
        </p>
      )}
    </>
  );
}
