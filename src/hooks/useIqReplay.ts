// Native analysis of the selected IQ take: the timeline overview, the
// selected range's waveform, its replay through the decoder and detailed
// dissection of the recovered frame shown in the inspector.
import { useEffect, useMemo, useState } from 'react';
import type { Dissection, IqDecodeResult, IqOverview, IqTake, RadioConfig } from '../lib/types';
import { iqFrames } from '../lib/iq';
import { inspectedFrame, dissectionRequest, nativeDissection } from '../lib/dissection';
import type { IqSelection } from './useIqSelection';

export function useIqReplay({
  take,
  focus,
  selection: { selection, view, explicit, dragging, selectedPacket },
  config,
  keyRevision,
  timelineWidth,
}: {
  take: IqTake | undefined;
  focus: { id: string; packet: number } | null | undefined;
  selection: IqSelection;
  config: RadioConfig;
  keyRevision: number;
  /** The timeline's width in pixels, if shown. */
  timelineWidth: () => number | undefined;
}) {
  const [overview, setOverview] = useState<{ key: string; data: IqOverview } | null>(null);
  const [detail, setDetail] = useState<{ key: string; data: IqOverview } | null>(null);
  const [plotError, setPlotError] = useState('');
  /** Replay with the receiver's settings instead of the take's own. */
  const [useSettings, setUseSettings] = useState(false),
    [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: IqDecodeResult;
    error?: string;
  } | null>(null);
  const [resultIndex, setResultIndex] = useState(0);
  const [dissection, setDissection] = useState<{
    key: string;
    data?: Dissection;
    error?: string;
  } | null>(null);
  const decoderSettings = useSettings ? config : undefined;
  const plotKey = `${take?.id}:${view.join(':')}`;
  const selectionKey = `${take?.id}:${selection.join(':')}:${selectedPacket ?? 'range'}:${useSettings ? JSON.stringify(config) : 'stored'}:${attempt}`;
  const plot = overview?.key === plotKey ? overview.data : null;
  const detailPlot = detail?.key === selectionKey ? detail.data : null;
  const current = explicit && !dragging && result?.key === selectionKey ? result : null;
  const replay = current?.data;
  const decoding = explicit && !dragging && !current;
  // Custom frames are shown with the format they were received or replayed with.
  const recordedFormat = take?.config?.custom;
  const replayFormat = decoderSettings ? decoderSettings.custom : recordedFormat;
  const packets = useMemo(
    () => iqFrames(take?.packets ?? [], recordedFormat),
    [take, recordedFormat],
  );
  const recovered = useMemo(
    () => iqFrames(replay?.packets ?? [], replayFormat),
    [replay, replayFormat],
  );
  const target = recovered[resultIndex];
  const inspectKey = `${selectionKey}:${resultIndex}:${keyRevision}`;
  const detailed = dissection?.key === inspectKey ? dissection : null;
  const needsDissection = !!target && !!window.dissector && nativeDissection(target.protocol);
  const inspectorFrame = target
    ? inspectedFrame({ ...target, dissection: detailed?.data })
    : undefined;
  useEffect(() => {
    setUseSettings(false);
    setResult(null);
    setDetail(null);
    setOverview(null);
  }, [take?.id, take?.samples, focus]);
  useEffect(() => {
    if (!take || !window.iq) return;
    let cancelled = false;
    setPlotError('');
    const timer = setTimeout(() => {
      window
        .iq!.overview(
          take.id,
          view[0],
          view[1],
          Math.max(16, Math.min(2048, Math.round(timelineWidth() ?? 1024))),
          'timeline',
        )
        .then((data) => {
          if (!cancelled) setOverview({ key: plotKey, data });
        })
        .catch((e) => {
          if (!cancelled) setPlotError(e.message);
        });
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [take, view, plotKey]);
  useEffect(() => {
    if (!take || !window.iq || !explicit || dragging) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void window
        .iq!.overview(take.id, selection[0], selection[1], 1024, 'detail')
        .then((data) => {
          if (!cancelled) setDetail({ key: selectionKey, data });
        })
        .catch(() => {
          /* Decode errors are reported alongside the selection. */
        });
      void window
        .iq!.decode(
          take.id,
          selection[0],
          selection[1],
          decoderSettings,
          selectedPacket ?? undefined,
        )
        .then((data) => {
          if (!cancelled) {
            setResult({ key: selectionKey, data });
            setResultIndex(
              selectedPacket === null
                ? 0
                : data.packets.findIndex((p) => p.referenceIndex === selectedPacket),
            );
          }
        })
        .catch((e) => {
          if (!cancelled) setResult({ key: selectionKey, error: e.message });
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      void window.iq?.cancelDecode();
    };
  }, [take, selection, selectionKey, explicit, dragging, decoderSettings, selectedPacket]);
  useEffect(() => {
    if (!needsDissection || !target) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      window
        .dissector!.decode(dissectionRequest(recovered, target))
        .then((data) => {
          if (!cancelled) setDissection({ key: inspectKey, data });
        })
        .catch((e) => {
          if (!cancelled) setDissection({ key: inspectKey, error: e.message });
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      void window.dissector?.stop();
    };
  }, [target, needsDissection, inspectKey, recovered, resultIndex]);
  return {
    /** The take's captured frames. */
    packets,
    plot,
    plotError,
    detailPlot,
    /** The finished replay of the current selection, if any. */
    current,
    replay,
    decoding,
    recovered,
    target,
    resultIndex,
    setResultIndex,
    detailed,
    needsDissection,
    inspectorFrame,
    useReceiverSettings: () => setUseSettings(true),
    decodeAgain: () => setAttempt((n) => n + 1),
    clearResult: () => setResult(null),
  };
}

export type IqReplay = ReturnType<typeof useIqReplay>;
