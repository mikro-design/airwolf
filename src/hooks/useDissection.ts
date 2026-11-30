import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { touchDissection } from '../lib/dissection-cache';
import { dissectionRequest, nativeDissection } from '../lib/dissection';
import type { EnOceanProfileContext } from '../lib/enocean-profile';
import type { Frame } from '../lib/types';

/**
 * Detailed decoding of the selected frame by the native dissector: request,
 * cancellation, failure and retry, and re-dissection when keys change.
 */
export function useDissection({
  frames,
  setFrames,
  selectedFrame,
  enabled,
  recency,
  equipmentProfiles,
}: {
  frames: Frame[];
  setFrames: Dispatch<SetStateAction<Frame[]>>;
  selectedFrame: Frame | undefined;
  /** The Live analysis workspace is showing. */
  enabled: boolean;
  recency: { current: Set<number> };
  equipmentProfiles: { current: EnOceanProfileContext };
}) {
  const [failure, setFailure] = useState<{ frame: Frame; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [keyRevision, setKeyRevision] = useState(0);
  const contextFrames = useRef(frames);
  contextFrames.current = frames;
  const needsDissection =
    enabled && !!window.dissector && !!selectedFrame && nativeDissection(selectedFrame.protocol);
  // Pending is derived before paint: never show a provisional field tree.
  const loading = needsDissection && !selectedFrame?.dissection && failure?.frame !== selectedFrame;
  const status =
    failure && failure.frame === selectedFrame
      ? `Detailed decoding failed · showing captured frame fields · ${failure.message}`
      : '';
  useEffect(() => {
    if (!needsDissection || !window.dissector || !selectedFrame) return;
    if (selectedFrame.dissection) {
      touchDissection(recency.current, selectedFrame.id);
      return;
    }
    let cancelled = false;
    const target = selectedFrame;
    const timer = setTimeout(() => {
      if (!contextFrames.current.includes(target)) return;
      window
        .dissector!.decode(
          dissectionRequest(
            contextFrames.current,
            target,
            equipmentProfiles.current.evidenceFor(target),
          ),
        )
        .then((dissection) => {
          if (cancelled) return;
          touchDissection(recency.current, target.id);
          setFrames((old) => {
            return old.map((f) => {
              if (f === target) return { ...f, dissection };
              if (f.dissection && !recency.current.has(f.id))
                return { ...f, dissection: undefined };
              return f;
            });
          });
        })
        .catch((error) => {
          if (!cancelled) setFailure({ frame: target, message: error.message });
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      void window.dissector?.stop();
    };
  }, [selectedFrame, needsDissection, attempt]);
  // Either key store changed: re-dissect. A local counter, since the Zigbee
  // and LoRaWAN stores number their revisions independently.
  const keysChanged = useCallback(() => {
    setKeyRevision((value) => value + 1);
    recency.current.clear();
    setFailure(null);
    setFrames((old) =>
      old.map((frame) => (frame.dissection ? { ...frame, dissection: undefined } : frame)),
    );
    setAttempt((value) => value + 1);
  }, []);
  return {
    loading,
    /** A failure message for the selected frame, or ''. */
    status,
    keyRevision,
    keysChanged,
    clearFailure: () => setFailure(null),
    retry: () => {
      setFailure(null);
      setAttempt((value) => value + 1);
    },
  };
}
