// Sample arithmetic for the IQ timeline: selections, views and zoom, as
// [first, end) sample spans of one take.
import type { NativePacket } from './types';

export type Span = [number, number];

export const clampSample = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, Math.round(value)));

/** Samples in `us` microseconds at `rateHz`. */
export const contextSamples = (us: number, rateHz: number) => Math.round((us * rateHz) / 1e6);

/** A packet's interval plus `margin` samples each side, within the take. */
export function packetSpan(packet: NativePacket, margin: number, samples: number): Span {
  return [
    Math.max(0, packet.firstSample - margin),
    Math.min(samples, (packet.loraReplayEndSample ?? packet.endSample) + margin),
  ];
}

/**
 * The view to show a selected range in: unchanged when the range is inside
 * it and not tiny, otherwise five times the range (at least 1 ms) around it.
 */
export function viewForRange(range: Span, view: Span, samples: number, rateHz: number): Span {
  if (
    range[0] >= view[0] &&
    range[1] <= view[1] &&
    range[1] - range[0] >= (view[1] - view[0]) / 100
  )
    return view;
  const width = Math.min(samples, Math.max((range[1] - range[0]) * 5, rateHz / 1000));
  const first = clampSample((range[0] + range[1] - width) / 2, 0, samples - width);
  return [first, first + width];
}

/** Zoom the view by `factor` around `center`. */
export function zoomView(view: Span, factor: number, center: number, samples: number): Span {
  const width = clampSample((view[1] - view[0]) * factor, Math.min(16, samples), samples);
  const first = clampSample(center - width / 2, 0, samples - width);
  return [first, first + width];
}

/** Move one edge of a selection, keeping it at least one sample wide. */
export function moveEdge(selection: Span, which: 0 | 1, value: number, samples: number): Span {
  return which === 0
    ? [clampSample(value, 0, selection[1] - 1), selection[1]]
    : [selection[0], clampSample(value, selection[0] + 1, samples)];
}

/**
 * The sample under a pointer at `fraction` (0..1) of the timeline's width.
 * With `snap`, within 8 px of a packet edge it lands on that edge.
 */
export function sampleAtFraction(
  view: Span,
  fraction: number,
  widthPx: number,
  snap: readonly NativePacket[] | null,
) {
  let n = clampSample(view[0] + fraction * (view[1] - view[0]), view[0], view[1]);
  if (snap) {
    const threshold = ((view[1] - view[0]) * 8) / widthPx;
    let best = threshold;
    for (const p of snap)
      for (const edge of [p.firstSample, p.endSample]) {
        const d = Math.abs(n - edge);
        if (d < best) {
          best = d;
          n = edge;
        }
      }
  }
  return n;
}
