// The IQ timeline's view and selection on the selected take: which samples
// are shown, which are selected (a captured frame, RF activity or a dragged
// range) and the context added around a selected frame.
import { useEffect, useState } from 'react';
import type { IqTake } from '../lib/types';
import {
  contextSamples,
  moveEdge,
  packetSpan,
  viewForRange,
  zoomView,
  type Span,
} from '../lib/iq-selection';

export function useIqSelection(
  take: IqTake | undefined,
  focus: { id: string; packet: number } | null | undefined,
) {
  const [selection, setSelection] = useState<Span>([0, 1]),
    [view, setView] = useState<Span>([0, 1]);
  /** Whether the user chose a selection (otherwise it is the whole take). */
  const [explicit, setExplicit] = useState(false),
    [dragging, setDragging] = useState(false);
  const [selectedPacket, setSelectedPacket] = useState<number | null>(null),
    [selectedActivity, setSelectedActivity] = useState('');
  /** Context around a selected frame (µs). */
  const [padding, setPadding] = useState(100);
  useEffect(() => {
    const p = take && focus && take.id === focus.id ? take.packets[focus.packet] : undefined;
    // LTE intervals already include the acquisition and combining samples
    // (NR: the SS/PBCH block, aligned to the resampling cycle).
    // Extra lead-in changes synchronization/combining and can lose the selected
    // occurrence. Start with its exact retained context; trimming remains free.
    // NB-IoT must find the cell (NPSS/NSSS) and confirm its MIB-NB before the
    // selected block: 400 ms each side covers that.
    const decoder = take?.config?.decoder;
    const context = decoder === 'lte' || decoder === 'nr' ? 0 : decoder === 'nbiot' ? 400000 : 100;
    const margin = contextSamples(context, take?.sampleRateHz ?? 0);
    setPadding(context);
    setView([0, take?.samples ?? 1]);
    setSelection(p ? packetSpan(p, margin, take!.samples) : [0, take?.samples ?? 1]);
    setExplicit(!!p);
    setSelectedPacket(p ? focus!.packet : null);
    setSelectedActivity('');
  }, [take?.id, take?.samples, focus]);
  function selectPacket(index: number) {
    const p = take?.packets[index];
    if (!p) return;
    setSelectedPacket(index);
    setSelectedActivity('');
    setExplicit(true);
    const range = packetSpan(p, contextSamples(padding, take.sampleRateHz), take.samples);
    setSelection(range);
    const next = viewForRange(range, view, take.samples, take.sampleRateHz);
    if (next !== view) setView(next);
  }
  /** Select a range that is not a captured frame (RF activity). */
  function selectRange(first: number, end: number) {
    setSelectedPacket(null);
    setSelection([first, end]);
    setExplicit(true);
  }
  function edge(which: 0 | 1, value: number) {
    if (!take) return;
    setExplicit(true);
    setSelection((old) => moveEdge(old, which, value, take.samples));
  }
  function zoom(factor: number) {
    if (!take) return;
    const center = explicit ? (selection[0] + selection[1]) / 2 : (view[0] + view[1]) / 2;
    setView(zoomView(view, factor, center, take.samples));
  }
  function clear() {
    setExplicit(false);
    setSelectedPacket(null);
    setSelectedActivity('');
  }
  return {
    selection,
    setSelection,
    view,
    setView,
    explicit,
    setExplicit,
    dragging,
    setDragging,
    selectedPacket,
    setSelectedPacket,
    selectedActivity,
    setSelectedActivity,
    padding,
    setPadding,
    selectPacket,
    selectRange,
    edge,
    zoom,
    clear,
  };
}

export type IqSelection = ReturnType<typeof useIqSelection>;
