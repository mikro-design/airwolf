// Spectrum persistence: a frequency x level density of recent spectra, the
// view analyzers call persistence or a spectrum histogram. Bursts that a
// trace shows as flicker build up as a bright area at their level; steady
// carriers as a thin bright line; noise as a band at the floor.

export interface PersistenceView {
  /** FFT-shifted bins cover lo ± rate / 2; the view shows [cropStart, cropStart + cropWidth). */
  cropStart: number;
  cropWidth: number;
  /** Top of the level axis (dBFS) and its height (dB). */
  reference: number;
  range: number;
}

export class PersistenceGrid {
  readonly columns: number;
  readonly rows: number;
  readonly view: PersistenceView;
  /** Decayed hit count per cell, row-major with row 0 at the top (strongest level). */
  readonly cells: Float32Array;
  /**
   * Decayed number of frames added. Each frame adds a total of 1 to every
   * column it covers (split across the column's bins), so a cell's share of
   * time is cells / weight whatever the number of bins per column.
   */
  weight = 0;
  private last = NaN;
  private columnOf = new Int32Array(0);
  private binsIn = new Float32Array(0);
  private mappedFor = -1;

  constructor(columns: number, rows: number, view: PersistenceView) {
    this.columns = Math.max(1, Math.floor(columns));
    this.rows = Math.max(1, Math.floor(rows));
    this.view = view;
    this.cells = new Float32Array(this.columns * this.rows);
  }

  matches(columns: number, rows: number, view: PersistenceView) {
    return (
      this.columns === Math.max(1, Math.floor(columns)) &&
      this.rows === Math.max(1, Math.floor(rows)) &&
      this.view.cropStart === view.cropStart &&
      this.view.cropWidth === view.cropWidth &&
      this.view.reference === view.reference &&
      this.view.range === view.range
    );
  }

  /** The row a level falls in; levels beyond the axis are clamped to its edges, as the trace is. */
  row(db: number) {
    const fraction = Math.max(0, Math.min(1, (this.view.reference - db) / this.view.range));
    return Math.min(this.rows - 1, Math.floor(fraction * this.rows));
  }

  /**
   * Add one spectrum at time `now` (ms). Older content decays with the given
   * half-life (ms); Infinity keeps everything until cleared.
   */
  add(values: readonly number[], now: number, halfLifeMs: number) {
    const n = values.length;
    if (!n) return;
    if (Number.isFinite(this.last) && Number.isFinite(halfLifeMs)) {
      const factor = 0.5 ** (Math.max(0, now - this.last) / halfLifeMs);
      for (let k = 0; k < this.cells.length; k++) this.cells[k] *= factor;
      this.weight *= factor;
    }
    this.last = now;
    this.map(n);
    for (let i = 0; i < n; i++) {
      const column = this.columnOf[i];
      if (column < 0 || Number.isNaN(values[i])) continue;
      this.cells[this.row(values[i]) * this.columns + column] += 1 / this.binsIn[column];
    }
    this.weight += 1;
  }

  // Which column each of n bins falls in (-1 outside the view), and how many
  // bins each column holds. Computed in bin units so float rounding cannot
  // move a bin across a column edge.
  private map(n: number) {
    if (this.mappedFor === n) return;
    const { cropStart, cropWidth } = this.view,
      offset = n * cropStart,
      width = n * cropWidth;
    this.columnOf = new Int32Array(n);
    this.binsIn = new Float32Array(this.columns);
    for (let i = 0; i < n; i++) {
      const position = i - offset;
      const column =
        position < -1e-6 || position >= width - 1e-6
          ? -1
          : Math.min(this.columns - 1, Math.floor(((position + 1e-6) * this.columns) / width));
      this.columnOf[i] = column;
      if (column >= 0) this.binsIn[column]++;
    }
    this.mappedFor = n;
  }

  /** The share of recent time (0-1) the level at (column, row) was seen there. */
  share(column: number, row: number) {
    if (!this.weight || column < 0 || column >= this.columns || row < 0 || row >= this.rows)
      return 0;
    return Math.min(1, this.cells[row * this.columns + column] / this.weight);
  }

  clear() {
    this.cells.fill(0);
    this.weight = 0;
    this.last = NaN;
  }

  /**
   * RGBA pixels, one per cell. Brightness follows the logarithm of the share
   * of time, so a level seen 1% of the time is still visible beside a
   * carrier present 100% of it. Empty cells are transparent.
   */
  pixels(out?: Uint8ClampedArray) {
    const data = out ?? new Uint8ClampedArray(this.cells.length * 4);
    const scale = this.weight;
    for (let k = 0; k < this.cells.length; k++) {
      const share = scale ? Math.min(1, this.cells[k] / scale) : 0,
        o = k * 4;
      if (share < 1e-4) {
        data[o + 3] = 0;
        continue;
      }
      // 1e-4 .. 1 mapped onto 0 .. 1.
      const t = Math.max(0, Math.min(1, 1 + Math.log10(share) / 4));
      const [r, g, b] = persistenceColor(t);
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 90 + Math.round(165 * t);
    }
    return data;
  }
}

// Rare levels are deep blue, common ones yellow-white: the opposite end of
// the palette from the amber live trace drawn on top.
const stops: [number, number, number, number][] = [
  [0, 30, 40, 120],
  [0.35, 40, 120, 190],
  [0.65, 60, 200, 170],
  [0.85, 220, 230, 110],
  [1, 255, 250, 220],
];
export function persistenceColor(t: number): [number, number, number] {
  const k = Math.max(
    1,
    stops.findIndex(([p]) => p >= t),
  );
  const [p0, r0, g0, b0] = stops[k - 1],
    [p1, r1, g1, b1] = stops[Math.min(k, stops.length - 1)],
    f = p1 === p0 ? 0 : (t - p0) / (p1 - p0);
  return [
    Math.round(r0 + (r1 - r0) * f),
    Math.round(g0 + (g1 - g0) * f),
    Math.round(b0 + (b1 - b0) * f),
  ];
}

export const persistenceHalfLives = [
  { label: 'Short · 0.5 s', ms: 500 },
  { label: 'Medium · 3 s', ms: 3000 },
  { label: 'Long · 20 s', ms: 20000 },
  { label: 'Infinite', ms: Infinity },
] as const;
