// The new-version check's state, shared by the launch notice and Settings.
// The desktop app asks GitHub for the latest release (electron/update-check.cjs);
// the browser demo has no bridge and never checks.
import type { UpdateCheckResult } from './types';

export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'current'; current: string }
  | { status: 'available'; current: string; latest: string; url: string }
  | { status: 'failed'; message: string };

let state: UpdateState = { status: 'idle' };
const listeners = new Set<() => void>();
function set(next: UpdateState) {
  state = next;
  listeners.forEach((listener) => listener());
}

export const updates = {
  supported: () => typeof window !== 'undefined' && !!window.updates,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  state: () => state,
  /** automatic: the launch check, which fails silently and is skipped in development. */
  async check(automatic = false) {
    const bridge = window.updates;
    if (!bridge || state.status === 'checking') return;
    const before = state;
    set({ status: 'checking' });
    let result: UpdateCheckResult | null;
    try {
      result = await bridge.check(automatic);
    } catch (e) {
      set(automatic ? before : { status: 'failed', message: (e as Error).message });
      return;
    }
    if (!result) set(before);
    else if (result.newer)
      set({ status: 'available', current: result.current, latest: result.latest, url: result.url });
    else set({ status: 'current', current: result.current });
  },
  open(url: string) {
    void window.updates?.open(url);
  },
};
