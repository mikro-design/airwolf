import type { ReceiverSettings } from '../hooks/useReceiverSettings';
import { esbRateLabel } from '../lib/esb';
import { blePhyLabel } from '../lib/receiver';
import type { SourceMode } from '../lib/receiver-config';
import type {
  BleAuxFollowStatus,
  BleFollowStatus,
  BlePeriodicFollowStatus,
  RadioStatus,
} from '../lib/types';

/** The capture status bar: source, session name, receiver state and tuning. */
export default function StatusBar({
  rx,
  mode,
  active,
  running,
  fileName,
  radioStatus,
  following,
  auxiliary,
  periodic,
  displayFrequency,
}: {
  rx: ReceiverSettings;
  mode: SourceMode;
  /** The demo or live receiver is running. */
  active: boolean;
  /** The demo generator is running. */
  running: boolean;
  fileName: string;
  radioStatus: RadioStatus;
  following: BleFollowStatus | undefined;
  auxiliary: BleAuxFollowStatus | undefined;
  periodic: BlePeriodicFollowStatus | undefined;
  displayFrequency: number;
}) {
  const { backend, profile, sampleRate, esbSettings } = rx;
  const { decoder, demoProtocol, ble, connection, preset, channel } = rx.receiver;
  const tracking = periodic ?? following ?? auxiliary;
  return (
    <footer className="statusbar" aria-label="Capture status">
      <span className={`session-badge ${mode === 'live' && active ? 'live' : ''}`}>
        <i className="dot" />
        {mode === 'demo'
          ? 'DEMO'
          : mode === 'live'
            ? backend === 'pluto'
              ? 'PLUTO RX'
              : backend === 'fsw'
                ? 'FSW RX'
                : 'HACKRF RX'
            : 'IMPORTED'}
      </span>
      <strong className="status-file" title={fileName}>
        {fileName}
      </strong>
      <span
        className={`status-message ${mode === 'live' && radioStatus.state === 'error' ? 'error' : ''}`}
        role={mode === 'live' && radioStatus.state === 'error' ? 'alert' : undefined}
        aria-live="polite"
        title={
          mode === 'live'
            ? `${radioStatus.message}${periodic ? ` · ${periodic.message} · ${periodic.verifiedEvents} verified events · ${periodic.verifiedChains} chains · ${periodic.skippedWindows} late · ${periodic.missedWindows} missed · ${periodic.ambiguousPackets} unresolved` : following ? ` · ${following.verifiedEvents} verified events · ${following.skippedEvents} skipped` : auxiliary ? ` · ${auxiliary.observedPointers} pointers · ${auxiliary.verifiedPackets} verified · ${auxiliary.skippedLate} late · ${auxiliary.missedWindows} missed · ${auxiliary.rejectedPointers} rejected` : ''}`
            : undefined
        }
      >
        {mode === 'demo'
          ? `Demo ${running ? 'running' : 'paused'} · synthetic ${demoProtocol ? 'frames & spectrum' : 'spectrum only'}`
          : mode === 'import'
            ? 'Packet bytes · no IQ'
            : periodic
              ? `${periodic.message} · ${periodic.verifiedEvents} verified · ${periodic.verifiedChains} chains · ${periodic.skippedWindows} late · ${periodic.missedWindows} missed`
              : following
                ? ['waiting', 'acquiring', 'tracking'].includes(following.state)
                  ? `${following.state === 'waiting' ? 'Awaiting CONNECT_IND' : following.state === 'acquiring' ? 'Acquiring connection' : following.message.startsWith('Re-acquiring') ? 'Re-acquiring timing after missed events' : following.message.includes('channel map changed') ? 'Following on channels seen in use (channel map update missed)' : 'Following connection'} · ${following.verifiedEvents} verified · ${following.skippedEvents} skipped${following.queueDroppedSamples || following.packetQueueDrops ? ' · host fell behind, packets lost' : ''}`
                  : following.message
                : auxiliary
                  ? `${auxiliary.state === 'waiting' ? 'Awaiting auxiliary pointer' : auxiliary.state === 'receiving' ? 'Receiving auxiliary advertising' : auxiliary.message} · ${auxiliary.verifiedPackets} verified · ${auxiliary.skippedLate} late · ${auxiliary.missedWindows} missed`
                  : radioStatus.state === 'error' || radioStatus.waitingForDevice
                    ? radioStatus.message
                    : !window.radio
                      ? 'USB reception requires the desktop app'
                      : `${radioStatus.state === 'streaming' ? 'Live' : radioStatus.state === 'starting' ? 'Starting' : 'Receiver idle'} · ${decoder === 'none' ? 'spectrum only' : 'spectrum & packets · experimental'}`}
      </span>
      <span className="status-right">
        {mode === 'import' ? (
          'Channel / RSSI unknown'
        ) : (
          <>
            {profile.short}
            {periodic
              ? ` · ${blePhyLabel(periodic.phy)} · ${periodic.state}`
              : following
                ? ` · ${blePhyLabel(following.phy ?? '1m')} · ${following.state}`
                : auxiliary
                  ? ` · ${blePhyLabel(auxiliary.phy)} · ${auxiliary.state}`
                  : ble.phy
                    ? ` · ${blePhyLabel(ble.phy)} · ${connection ? 'fixed data channel' : ble.advertising ? 'fixed auxiliary advertising' : 'advertising'}`
                    : preset
                      ? ` · ${preset.phy}${decoder === 'esb' ? ` · ${esbRateLabel(esbSettings!.rate)}` : ''}`
                      : ''}
            {channel !== undefined && profile.id !== 'enocean'
              ? profile.id === 'dsrc' && channel === 0
                ? ' · CH 1–4'
                : ` · CH ${tracking?.channel ?? channel}`
              : ''}{' '}
            <span className="divider-text">|</span> {displayFrequency.toFixed(3)} MHz{' '}
            <span className="divider-text">|</span> {sampleRate.toFixed(1)} MS/s
          </>
        )}
        <span className="divider-text">|</span> RX ONLY
      </span>
    </footer>
  );
}
