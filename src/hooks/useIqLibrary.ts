import { useEffect, useState } from 'react';
import type { IqState } from '../lib/types';

/** The IQ recorder's state: the take in progress and the saved takes. */
export function useIqLibrary(setNotice: (message: string) => void) {
  const [iqState, setIqState] = useState<IqState>({ active: null, captures: [] });
  useEffect(() => {
    if (!window.iq) return;
    let live = true;
    void window.iq
      .list()
      .then((state) => {
        if (live) setIqState(state);
      })
      .catch((error) => setNotice(error.message));
    const unsubscribe = window.iq.onState(setIqState);
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return [iqState, setIqState] as const;
}
