import { useRef, useState } from 'react';
import type { CustomSettings } from '../lib/custom-format';
import { EnOceanProfileContext } from '../lib/enocean-profile';
import { appendBounded, loadFrameHistory, saveFrameHistory } from '../lib/frame-history';
import { liveFrame } from '../lib/live-frame';
import type { Frame, NativePacket } from '../lib/types';
import { ZigbeeCounterContext } from '../lib/zigbee-counters';

/**
 * The packet list's session: its frames, selection, numbering, time origin
 * and name, and the per-session contexts frames are decoded with.
 */
export function usePacketSession(initial: Frame[], initialName: string) {
  const [frames, setFrames] = useState<Frame[]>(initial),
    [selected, setSelected] = useState<number | null>(null),
    [fileName, setFileName] = useState(initialName);
  const equipmentProfiles = useRef(new EnOceanProfileContext());
  const zigbeeCounters = useRef(new ZigbeeCounterContext());
  const nextId = useRef(initial.length + 1);
  const captureOrigin = useRef<number | null>(initial[0]?.time ?? null);
  // Frames whose detailed dissection is kept, most recently used last.
  const dissectionRecency = useRef(new Set<number>());
  // Live/demo history length, a user setting (read by long-lived listeners).
  const [frameHistory, setFrameHistory] = useState(loadFrameHistory);
  const frameHistoryRef = useRef(frameHistory);
  function chooseFrameHistory(limit: number, imported: boolean) {
    saveFrameHistory(limit);
    frameHistoryRef.current = limit;
    setFrameHistory(limit);
    // A shorter history applies at once; imported captures stay complete.
    if (!imported) setFrames((old) => (old.length > limit ? old.slice(-limit) : old));
  }
  function replaceFrames(next: Frame[]) {
    captureOrigin.current = next[0]?.time ?? null;
    dissectionRecency.current.clear();
    setFrames(next);
  }
  /** Starts a new session: its frames, the next frame number and its name. */
  function resetSession(next: {
    frames: Frame[];
    nextId: number;
    fileName: string;
    selected?: number | null;
  }) {
    replaceFrames(next.frames);
    setSelected(next.selected ?? null);
    nextId.current = next.nextId;
    setFileName(next.fileName);
  }
  /** Appends frames within the history limit. */
  function appendFrames(added: Frame[]) {
    setFrames((old) => appendBounded(old, added, frameHistoryRef.current));
  }
  /** Decodes live packets into numbered frames with the session's contexts. */
  function decodeLive(packets: NativePacket[], customFormat: CustomSettings | undefined) {
    const decoded = packets
      .map((packet) =>
        equipmentProfiles.current.apply(liveFrame(packet, nextId.current++, customFormat)),
      )
      .map((frame) => zigbeeCounters.current.apply(frame));
    if (captureOrigin.current === null && decoded.length) captureOrigin.current = decoded[0].time;
    return decoded;
  }
  return {
    frames,
    setFrames,
    selected,
    setSelected,
    fileName,
    setFileName,
    nextId,
    captureOrigin,
    dissectionRecency,
    equipmentProfiles,
    frameHistory,
    chooseFrameHistory,
    replaceFrames,
    resetSession,
    appendFrames,
    decodeLive,
  };
}
