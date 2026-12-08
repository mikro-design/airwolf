// Preferences kept between launches. Every view showing one subscribes, so a
// change in Settings and the same choice elsewhere (Discovery's band plan)
// stay in step. Without storage a choice still applies for this session.
import type { Region } from './bandplan';

const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string | null {
  if (memory.has(key)) return memory.get(key)!;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  memory.set(key, value);
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; the choice still applies.
  }
  listeners.forEach((listener) => listener());
}

export const settings = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** The allocation table Discovery names signals by, and whose LTE bands it searches. */
  bandPlan(): Region {
    return read('airwolf.bandPlan') === 'US' ? 'US' : 'EU';
  },
  setBandPlan(region: Region) {
    write('airwolf.bandPlan', region);
  },
  /** Whether the short intro plays at launch (it never plays with reduced motion). */
  intro(): boolean {
    return read('airwolf.intro') !== 'off';
  },
  setIntro(on: boolean) {
    write('airwolf.intro', on ? 'on' : 'off');
  },
  /** Whether the desktop app asks GitHub for a newer release at launch. */
  updateCheck(): boolean {
    return read('airwolf.updateCheck') !== 'off';
  },
  setUpdateCheck(on: boolean) {
    write('airwolf.updateCheck', on ? 'on' : 'off');
  },
  /** The release whose notice was dismissed; a later one is shown again. */
  dismissedUpdate(): string {
    return read('airwolf.updateDismissed') ?? '';
  },
  dismissUpdate(version: string) {
    write('airwolf.updateDismissed', version);
  },
};
