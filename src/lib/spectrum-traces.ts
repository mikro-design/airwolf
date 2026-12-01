// The spectrum view's trace buffers. They change on every frame, so they live
// outside React state; the plot draws them and the toolbar's marker, mask and
// clear actions read or reset them.
import type { PersistenceGrid } from './persistence';
import type { SpectrumData } from './types';

/** How many spectra the waterfall keeps (one per row). */
export const waterfallRows = 90;

/** What the last draw showed, for pointer handlers and marker searches. */
export interface DrawnView {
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

export class SpectrumTraces {
  /** Waterfall rows, newest first, and when each was received (ms). */
  history: number[][] = [];
  historyTimes: number[] = [];
  /** Max hold, min hold and the average trace of the displayed trace. */
  peaks: number[] = [];
  mins: number[] = [];
  average: number[] = [];
  /** The displayed (smoothed) trace. */
  averaged: number[] = [];
  grid: PersistenceGrid | null = null;
  /** The last live frame drawn, to tell a new frame from a redraw. */
  lastData: SpectrumData | null = null;
  /** Demo animation phase. */
  tick = 0;
  drawn: DrawnView | null = null;

  /** Add a received spectrum as the newest waterfall row. */
  push(bins: number[], now: number) {
    this.history.unshift(bins);
    if (this.history.length > waterfallRows) this.history.length = waterfallRows;
    this.historyTimes.unshift(now);
    if (this.historyTimes.length > waterfallRows) this.historyTimes.length = waterfallRows;
  }

  /** Forget everything when the tuning, mode or detector changes. */
  reset() {
    this.history = [];
    this.historyTimes = [];
    this.peaks = [];
    this.grid = null;
    this.mins = [];
    this.average = [];
    this.lastData = null;
    this.averaged = [];
  }

  /** The Clear traces button: start the traces and persistence over. */
  clear() {
    this.peaks = [];
    this.history = [];
    this.averaged = [];
    this.grid?.clear();
    this.mins = [];
    this.average = [];
  }
}
