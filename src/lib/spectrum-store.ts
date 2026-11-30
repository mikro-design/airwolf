// The latest live spectrum frame, outside React state. Frames arrive about 15
// times a second; only the spectrum view needs each one. Other components
// select the few values they show and re-render only when those change.
import { useSyncExternalStore } from 'react';
import type { SpectrumData } from './types';

export interface SpectrumStore {
  get(): SpectrumData | null;
  set(data: SpectrumData | null): void;
  subscribe(listener: () => void): () => void;
}

export function createSpectrumStore(): SpectrumStore {
  let latest: SpectrumData | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => latest,
    set(data) {
      if (data === latest) return;
      latest = data;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** A value derived from the latest frame. `select` must return a primitive or
 * a reference held by the frame, so an unchanged value keeps its identity. */
export function useSpectrum<T>(store: SpectrumStore, select: (data: SpectrumData | null) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
