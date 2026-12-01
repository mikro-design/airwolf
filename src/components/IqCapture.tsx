// The IQ Capture workspace: record or open takes, pick one from the library,
// select IQ on its timeline, replay the selection natively and export it.
import { memo, useEffect, useRef, useState } from 'react';
import { Circle, FolderOpen } from 'lucide-react';
import type { IqState, RadioConfig } from '../lib/types';
import { useIqTake } from '../hooks/useIqTake';
import { useIqSelection } from '../hooks/useIqSelection';
import { useIqReplay } from '../hooks/useIqReplay';
import IqRecorder from './iq/IqRecorder';
import IqTakeList from './iq/IqTakeList';
import IqTimeline from './iq/IqTimeline';
import IqSelectionPanel from './iq/IqSelectionPanel';
import IqExport from './iq/IqExport';
import IqTakeNotes from './iq/IqTakeNotes';
import IqInspectorPane from './iq/IqInspectorPane';

export default memo(function IqCapture({
  keyRevision = 0,
  state,
  config,
  onRecord,
  onNotice,
  focus,
}: {
  keyRevision?: number;
  focus?: { id: string; packet: number } | null;
  state: IqState;
  config: RadioConfig;
  onRecord(seconds: number): Promise<void>;
  onNotice(message: string): void;
}) {
  const takes = useIqTake(state.captures, focus?.id);
  const { capture, take, loadError } = takes;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  // View preferences kept while another take loads.
  const [auto, setAuto] = useState(true),
    [group, setGroup] = useState('source'),
    [snap, setSnap] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState(360),
    [detailHeight, setDetailHeight] = useState(220);
  const timeline = useRef<HTMLDivElement>(null),
    body = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      void window.iq?.cancelAnalysis();
    },
    [],
  );
  useEffect(() => {
    takes.selectNew(state.captures);
    if (state.error) setError(state.error);
  }, [state]);
  const sel = useIqSelection(take, focus);
  const run = useIqReplay({
    take,
    focus,
    selection: sel,
    config,
    keyRevision,
    timelineWidth: () => timeline.current?.clientWidth,
  });
  useEffect(() => setError(''), [take?.id, take?.samples, focus]);
  const busy = pending || !!state.active;
  const hopping = !!(config.bleFollow || config.bleAuxFollow || config.blePeriodicFollow);
  const reference = sel.selectedPacket === null ? undefined : run.packets[sel.selectedPacket];
  async function action(fn: () => Promise<unknown>) {
    setPending(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  const clear = () => {
    sel.clear();
    run.clearResult();
  };
  return (
    <main className="workspace iq-workspace" aria-label="IQ Capture">
      <header className="iq-header">
        <div>
          <h1>IQ timeline</h1>
          <span>Original samples · frame lanes · selection replay</span>
        </div>
        <button
          className="button"
          disabled={busy || !window.iq}
          onClick={() =>
            void action(async () => {
              const opened = await window.iq!.open();
              if (opened) takes.select(opened);
            })
          }
        >
          <FolderOpen size={14} /> Open SigMF
        </button>
      </header>
      <IqRecorder
        active={state.active}
        pending={pending}
        config={config}
        hopping={hopping}
        onRecord={(seconds) =>
          void action(() => (seconds === null ? window.iq!.stop() : onRecord(seconds)))
        }
      />
      {(error || run.plotError) && (
        <p className="iq-error" role="alert">
          {error || run.plotError}
        </p>
      )}
      <IqTakeList captures={state.captures} selectedId={capture?.id} onSelect={takes.select} />
      {capture && !take ? (
        <div className="iq-empty" role={loadError ? 'alert' : 'status'}>
          {loadError ? (
            <>
              <p>{loadError}</p>
              <button className="button" onClick={takes.retry}>
                Retry loading
              </button>
            </>
          ) : (
            'Loading recording…'
          )}
        </div>
      ) : !take ? (
        <div className="iq-empty">
          <Circle size={28} />
          <h2>Record the air. Inspect the samples.</h2>
          <p>
            Choose a channel and record a take, or open a SigMF recording.
            <br />
            Select a frame or drag a range to see what the original IQ decodes to.
          </p>
          {!window.iq && <p>IQ Capture requires the desktop app and native receiver.</p>}
        </div>
      ) : (
        <div
          className="iq-body"
          ref={body}
          style={{
            gridTemplateColumns: `minmax(360px,1fr) 7px clamp(300px, ${inspectorWidth}px, calc(100% - 367px))`,
          }}
        >
          <section className="iq-desk">
            <IqTimeline
              take={take}
              sel={sel}
              packets={run.packets}
              plot={run.plot}
              plotError={run.plotError}
              auto={auto}
              onAuto={setAuto}
              group={group}
              onGroup={setGroup}
              snap={snap}
              onSnap={setSnap}
              busy={busy}
              onRemove={() => void action(() => window.iq!.remove(take.id))}
              onClear={clear}
              timeline={timeline}
            />
            <IqSelectionPanel
              take={take}
              sel={sel}
              replay={run}
              reference={reference}
              config={config}
              auto={auto}
              detailHeight={detailHeight}
              onDetailHeight={setDetailHeight}
              onClear={clear}
            />
            <IqExport
              take={take}
              sel={sel}
              focus={focus}
              pending={pending}
              onSave={(description) =>
                void action(async () => {
                  const saved = await window.iq!.save(take.id, ...sel.selection, description);
                  if (saved)
                    onNotice(`Saved ${saved.samples.toLocaleString()} IQ samples · ${saved.path}`);
                })
              }
            />
            <IqTakeNotes take={take} frames={run.packets.length} plot={run.plot} view={sel.view} />
          </section>
          <IqInspectorPane
            width={inspectorWidth}
            onWidth={setInspectorWidth}
            body={body}
            replay={run}
            reference={reference}
            onNotice={onNotice}
          />
        </div>
      )}
    </main>
  );
});
