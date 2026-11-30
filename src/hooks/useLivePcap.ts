import { useEffect, useRef, useState } from 'react';
import { livePcapBatches, livePcapStopNotice } from '../lib/live-pcap';
import type { Frame, LivePcapState } from '../lib/types';

/**
 * Live capture to disk: every decoded live frame, regardless of the packet
 * list's history limit and filters.
 */
export function useLivePcap(setNotice: (message: string) => void) {
  const [livePcap, setLivePcap] = useState<LivePcapState | null>(null);
  const active = useRef(false);
  // Frames seen during a live capture that are not in it, by reason.
  const skipped = useRef({ skipped: 0, noLinkType: 0, dropped: 0 });
  useEffect(() => {
    const bridge = window.livePcap;
    if (!bridge) return;
    const apply = (state: LivePcapState) => {
      active.current = state.active;
      setLivePcap(state);
      if (state.error) setNotice(state.error);
    };
    // A reloaded display picks up a capture that is still writing.
    bridge.state().then(apply, () => {});
    return bridge.onState(apply);
  }, []);
  async function toggleLivePcap() {
    const bridge = window.livePcap;
    if (!bridge) return;
    try {
      if (active.current) {
        const state = await bridge.stop();
        setNotice(livePcapStopNotice(state, skipped.current));
      } else {
        skipped.current = { skipped: 0, noLinkType: 0, dropped: 0 };
        const state = await bridge.start();
        active.current = state.active;
      }
    } catch (error) {
      setNotice((error as Error).message);
    }
  }
  /** Writes one live batch's frames; `dropped` counts frames lost before display. */
  function recordLiveFrames(decoded: Frame[], dropped: number) {
    if (active.current) skipped.current.dropped += dropped;
    if (active.current && decoded.length && window.livePcap) {
      const { batches, skipped: unwritten, noLinkType } = livePcapBatches(decoded);
      skipped.current.skipped += unwritten;
      skipped.current.noLinkType += noLinkType;
      if (batches.length)
        window.livePcap.append(batches).catch((error) => setNotice(error.message));
    }
  }
  return { livePcap, toggleLivePcap, recordLiveFrames };
}
