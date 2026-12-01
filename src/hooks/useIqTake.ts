// Which IQ take is selected, and loading its packets. A new recording is
// selected as it appears.
import { useEffect, useRef, useState } from 'react';
import type { IqState, IqTake } from '../lib/types';

export function useIqTake(captures: IqState['captures'], focusId: string | undefined) {
  const [id, setId] = useState<string | null>(focusId ?? null);
  const capture = captures.find((t) => t.id === id) ?? captures[0];
  const [loadedTake, setLoadedTake] = useState<IqTake | null>(null);
  const takeRequest = useRef<{ id: string; promise: Promise<IqTake> } | null>(null);
  const [takeLoadError, setTakeLoadError] = useState<{ id: string; message: string } | null>(null);
  const [takeAttempt, setTakeAttempt] = useState(0);
  const loadError =
    takeLoadError && takeLoadError.id === capture?.id ? takeLoadError.message : undefined;
  const take = loadedTake?.id === capture?.id ? loadedTake : undefined;
  const known = useRef(new Set(captures.map((t) => t.id)));
  // Completed takes are immutable. Fetch one packet set on selection; status
  // changes for other recordings must not restart analysis or clone all frames.
  useEffect(() => {
    if (!capture || !window.iq) return;
    let cancelled = false;
    setTakeLoadError(null);
    // Reuse an in-flight request across effect setup/cleanup (including React's
    // development checks); only one take is retained in this request slot.
    if (takeRequest.current?.id !== capture.id)
      takeRequest.current = { id: capture.id, promise: window.iq.take(capture.id) };
    const request = takeRequest.current;
    void request.promise
      .then((value) => {
        if (!cancelled) setLoadedTake(value);
      })
      .catch((e) => {
        if (takeRequest.current === request) takeRequest.current = null;
        if (!cancelled) setTakeLoadError({ id: capture.id, message: e.message });
      });
    return () => {
      cancelled = true;
    };
  }, [capture?.id, takeAttempt]);
  return {
    capture,
    take,
    loadError,
    select: setId,
    retry: () => setTakeAttempt((value) => value + 1),
    /** Select a recording that was not in the list before. */
    selectNew(list: IqState['captures']) {
      const fresh = list.find((t) => !known.current.has(t.id));
      if (fresh) setId(fresh.id);
      known.current = new Set(list.map((t) => t.id));
    },
  };
}
