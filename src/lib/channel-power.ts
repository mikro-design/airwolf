// Channel power and occupied bandwidth from a tone-normalized FFT spectrum.
//
// The receiver scales each Hann-windowed FFT so that a tone reads its power
// in its peak bin. Noise and wideband signals then read ENBW = 1.5 bins too
// high per bin, and a tone also leaks a quarter of its power into each
// neighbouring bin (1 + 0.25 + 0.25 = 1.5). Dividing the summed linear bin
// powers by 1.5 therefore gives the band's power for both.

export const hannEnbwBins = 1.5;

export interface ChannelPower {
  /** Integrated power in the band, dBFS (same scale as the bins). */
  powerDb: number;
  /** Width holding 99% of that power, MHz, and its edges. */
  obwMHz: number;
  obwLow: number;
  obwHigh: number;
  /** The band actually measured (clipped to the sampled band), MHz. */
  low: number;
  high: number;
  bins: number;
}

/**
 * Power between `low` and `high` (MHz) of an FFT-shifted spectrum centred
 * on `lo` with `rate` MHz of bandwidth. null when the band holds no bins.
 */
export function channelPower(
  values: readonly number[],
  lo: number,
  rate: number,
  low: number,
  high: number,
  enbw = hannEnbwBins,
): ChannelPower | null {
  const n = values.length;
  if (!n || !(high > low)) return null;
  // Bin i is centred on lo + (i / n - 0.5) * rate; take bins whose centre
  // lies in [low, high).
  const first = Math.max(0, Math.ceil(((low - lo) / rate + 0.5) * n - 1e-9)),
    last = Math.min(n - 1, Math.ceil(((high - lo) / rate + 0.5) * n - 1e-9) - 1);
  if (last < first) return null;
  const linear: number[] = [];
  let total = 0;
  for (let i = first; i <= last; i++) {
    const p = Number.isNaN(values[i]) ? 0 : 10 ** (values[i] / 10);
    linear.push(p);
    total += p;
  }
  const binMHz = rate / n,
    at = (i: number) => lo + (i / n - 0.5) * rate;
  // 99% occupied bandwidth: drop 0.5% of the power from each side.
  let lower = 0,
    upper = linear.length - 1,
    sum = 0;
  for (let k = 0; k < linear.length; k++) {
    sum += linear[k];
    if (sum > 0.005 * total) {
      lower = k;
      break;
    }
  }
  sum = 0;
  for (let k = linear.length - 1; k >= 0; k--) {
    sum += linear[k];
    if (sum > 0.005 * total) {
      upper = k;
      break;
    }
  }
  if (upper < lower) upper = lower;
  return {
    powerDb: total > 0 ? 10 * Math.log10(total / enbw) : -Infinity,
    obwMHz: (upper - lower + 1) * binMHz,
    obwLow: at(first + lower) - binMHz / 2,
    obwHigh: at(first + upper) + binMHz / 2,
    low: at(first) - binMHz / 2,
    high: at(last) + binMHz / 2,
    bins: last - first + 1,
  };
}

/** Linear-power exponential average: each update moves 1/16 of the way. */
export function averageTrace(
  previous: readonly number[],
  values: readonly number[],
  weight = 1 / 16,
) {
  if (previous.length !== values.length) return values.slice();
  return values.map(
    (v, i) => 10 * Math.log10((1 - weight) * 10 ** (previous[i] / 10) + weight * 10 ** (v / 10)),
  );
}
