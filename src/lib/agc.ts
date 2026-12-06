// Discovery's slow AGC for the HackRF, which has none of its own. Gain is
// changed only between listens, never during one, so no frame is cut by a
// gain step: a tuning that overloaded the receiver is listened to again one
// step lower, and later passes (Watch, Thorough's second listen) start from
// the gain that last worked. A tuning that stays quiet well below full scale
// steps back up, at most to where the plan started it.
//
// Overload: more than 1 in 10,000 samples at the 8-bit rails, or a frame
// whose mean level is near full scale. Constant-envelope signals (BLE,
// 802.15.4, ESB, LoRa, DSRC) clip at about 0 dBFS; Wi-Fi OFDM peaks about
// 10 dB above its mean, so it clips from about -10 dBFS.
import type { SurveyResult } from './forensics';
import type { FrontEnd } from './sweep';

export const clipShareLimit = 1e-4;
export const maxGainSteps = 3;
/** Mean frame level (dBFS) above which a frame counts as overloading. */
export const frameLimitDb = (decoder?: string) => (decoder === 'wifi' ? -12 : -3);
/** A tuning this far below its frame limit, with no clipping, may step up. */
export const headroomDb = 15;

export function clipShare(row: Pick<SurveyResult, 'clipped' | 'clippedOf'>) {
  return row.clipped && row.clippedOf ? row.clipped / row.clippedOf : 0;
}
export function overloaded(row: SurveyResult) {
  if ((row.config.backend ?? 'hackrf') !== 'hackrf') return false;
  return (
    clipShare(row) > clipShareLimit ||
    (row.frameMaxDb ?? -Infinity) > frameLimitDb(row.config.decoder)
  );
}
/** Plenty of headroom: nothing clipped and every frame well below the limit. */
export function quiet(row: SurveyResult) {
  return (
    (row.config.backend ?? 'hackrf') === 'hackrf' &&
    !row.clipped &&
    (row.frameMaxDb ?? -Infinity) < frameLimitDb(row.config.decoder) - headroomDb
  );
}
/** One step down: the RF amp first (the first stage, which overloads first),
 * then the LNA in its 8 dB steps, then the IF gain. Null: nothing left. */
export function lowered(f: FrontEnd): FrontEnd | null {
  if (f.amp) return { ...f, amp: false };
  if (f.lna >= 8) return { ...f, lna: f.lna - 8 };
  if (f.vga >= 8) return { ...f, vga: f.vga - 8 };
  return null;
}
/** One step up, the reverse of lowered, never past `ceiling`. */
export function raised(f: FrontEnd, ceiling: FrontEnd): FrontEnd | null {
  if (f.vga + 8 <= ceiling.vga) return { ...f, vga: f.vga + 8 };
  if (f.lna + 8 <= ceiling.lna) return { ...f, lna: f.lna + 8 };
  if (!f.amp && ceiling.amp) return { ...f, amp: true };
  return null;
}
export const frontOf = (config: { lna: number; vga: number; amp?: boolean }): FrontEnd => ({
  lna: config.lna,
  vga: config.vga,
  amp: config.amp ?? false,
});
/** Nominal total gain, dB: the RF amp adds about 14 dB. */
export const gainDb = (f: FrontEnd) => f.lna + f.vga + (f.amp ? 14 : 0);
/** A swept band that clipped in at least this share of sweeps is swept again lower. */
export const sweepClipShare = 0.05;
export const gainText = (f: FrontEnd) => `LNA ${f.lna} VGA ${f.vga}${f.amp ? ' + RF amp' : ''}`;
