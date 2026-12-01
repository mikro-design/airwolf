// Spectrum markers M1..M4: placed by the toolbar's peak search, a right-click
// on the plot or Add marker, on the trace the plot last drew.
import { useState } from 'react';
import {
  binFrequency,
  findPeaks,
  frequencyBin,
  freeMarkerId,
  nextPeak,
  type SpectrumMarker,
} from '../lib/spectrum-markers';
import type { SpectrumTraces } from '../lib/spectrum-traces';

export function useSpectrumMarkers(traces: SpectrumTraces) {
  const [markers, setMarkers] = useState<SpectrumMarker[]>([]),
    [activeMarker, setActiveMarker] = useState(0);
  // Place a marker (or move the active one) on bin i of the drawn trace.
  const placeMarker = (i: number, move: boolean) => {
    const view = traces.drawn;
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
    const view = traces.drawn;
    if (!view) return;
    const n = view.bins.length,
      taken = new Set(markers.map((m) => frequencyBin(m.frequency, n, view.lo, view.rate)));
    const free = findPeaks(view.bins, view.first, view.last).find((i) => !taken.has(i));
    placeMarker(free ?? frequencyBin(view.center, n, view.lo, view.rate), false);
  };
  const peakSearch = (next: boolean) => {
    const view = traces.drawn;
    if (!view) return;
    const found = findPeaks(view.bins, view.first, view.last);
    const active = markers.find((m) => m.id === activeMarker);
    const current = active
      ? frequencyBin(active.frequency, view.bins.length, view.lo, view.rate)
      : -1;
    placeMarker(next ? nextPeak(found, view.bins, current) : (found[0] ?? -1), markers.length > 0);
  };
  return {
    markers,
    setMarkers,
    activeMarker,
    setActiveMarker,
    placeMarker,
    addMarker,
    peakSearch,
  };
}
