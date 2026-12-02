import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createSpectrumStore } from '../lib/spectrum-store';
import type { CustomSettings } from '../lib/custom-format';
import { receiverKey, type Backend, type SourceMode } from '../lib/receiver-config';
import type { NativePacket, RadioConfig, RadioStatus } from '../lib/types';

/**
 * The live receiver's lifecycle: which source is current, starting and
 * stopping the native receiver, restarting it when settings change, the
 * spectrum/status/packet subscriptions and their gates, and Discovery's
 * ownership of the radio while it scans.
 */
export function useLiveReception({
  mode,
  setMode,
  backendRef,
  config,
  tuning,
  onPackets,
  onDeviceMoved,
}: {
  mode: SourceMode;
  setMode: (mode: SourceMode) => void;
  backendRef: MutableRefObject<Backend>;
  /** The configuration the sidebar selects; a wanted receiver follows it. */
  config: RadioConfig;
  tuning: { frequency: number; sampleRate: number; following: boolean; serial: string };
  /** Live packets past the gates, with the custom format they were received with. */
  onPackets: (
    packets: NativePacket[],
    customFormat: CustomSettings | undefined,
    newlyDropped: number,
  ) => void;
  /** The Pluto was plugged back in at this USB URI and reception resumed on it. */
  onDeviceMoved?: (uri: string) => void;
}) {
  const [radioStatus, setRadioStatus] = useState<RadioStatus>({
    state: 'idle',
    message: 'Receiver idle',
  });
  const [spectrum] = useState(createSpectrumStore);
  const setData = spectrum.set;
  const [packetDrops, setPacketDrops] = useState(0);
  const [surveyActive, setSurveyActive] = useState(false);
  // Discovery or Forensics owns the radio while it scans.
  const surveyOwner = useRef(false);
  const resumePacketsAt = useRef(0);
  const receiverWanted = useRef(false);
  const sourceRequest = useRef(0);
  const pendingSource = useRef<{ mode: SourceMode; backend: Backend } | null>(null);
  // Effective configuration of the last receiver start (see receiverKey).
  const startedReceiver = useRef('');
  const startedConfig = useRef<RadioConfig | null>(null);
  const movedHandler = useRef(onDeviceMoved);
  movedHandler.current = onDeviceMoved;
  // Custom frames are summarised with the format they were received with.
  const receivedCustomFormat = useRef<CustomSettings | undefined>(undefined);
  const relayDropped = useRef(0);
  const packetHandler = useRef(onPackets);
  packetHandler.current = onPackets;
  const desiredTuning = useRef({
    frequency: 2425,
    sampleRate: 8,
    mode,
    bleFollow: false,
    serial: '',
  });
  desiredTuning.current = {
    // Session changes take effect before asynchronous receiver shutdown.
    // Status updates during shutdown must not restore the old mode.
    ...desiredTuning.current,
    frequency: tuning.frequency,
    sampleRate: tuning.sampleRate,
    bleFollow: tuning.following,
    serial: tuning.serial,
  };
  useEffect(() => {
    if (!window.radio) return;
    const a = window.radio.onSpectrum((event) => {
        if (surveyOwner.current) return;
        if (
          desiredTuning.current.mode === 'live' &&
          (!desiredTuning.current.serial ||
            !event.deviceSerial ||
            event.deviceSerial === desiredTuning.current.serial) &&
          (desiredTuning.current.bleFollow ||
            event.frequencyHz === Math.round(desiredTuning.current.frequency * 1e6)) &&
          event.sampleRateHz === desiredTuning.current.sampleRate * 1e6
        )
          setData(event);
      }),
      b = window.radio.onStatus((status) => {
        setRadioStatus(status);
        // The main process restarted the receiver on the Pluto's new USB
        // address: record that start, so the settings change that follows
        // does not restart it again.
        const last = startedConfig.current;
        if (status.iioUri && last?.iio) {
          startedConfig.current = { ...last, iio: { ...last.iio, uri: status.iioUri } };
          startedReceiver.current = receiverKey(startedConfig.current);
          movedHandler.current?.(status.iioUri);
        }
        if (
          status.state === 'error' ||
          (status.state === 'idle' && (status.follow || status.auxFollow || status.periodicFollow))
        )
          receiverWanted.current = false;
      }),
      c = window.radio.onPackets(({ packets, dropped }) => {
        // Retain the final queued packets after native shutdown; status can arrive
        // before the renderer acknowledges the last packet batch.
        if (surveyOwner.current || desiredTuning.current.mode !== 'live') return;
        const accepted = packets.filter((packet) => packet.time >= resumePacketsAt.current);
        // The relay's count is cumulative until the receiver restarts.
        const newlyDropped =
          dropped >= relayDropped.current ? dropped - relayDropped.current : dropped;
        relayDropped.current = dropped;
        packetHandler.current(accepted, receivedCustomFormat.current, newlyDropped);
        setPacketDrops(dropped);
      });
    return () => {
      a();
      b();
      c();
    };
  }, []);
  useEffect(() => {
    if (mode !== 'live' || !receiverWanted.current || !window.radio) return;
    // Coalesce slider edits and serialize stop/configure/start in the native adapter.
    const timer = setTimeout(() => {
      if (!receiverWanted.current) return;
      // Opening a Forensics result starts its exact configuration; the state
      // updates that follow must not restart an identical receiver.
      if (receiverKey(config) === startedReceiver.current) return;
      setData(null);
      startReceiver(config).catch((error) => {
        receiverWanted.current = false;
        setRadioStatus({ state: 'error', message: error.message });
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [mode, config]);
  // Live batches still queued in the main process arrive after stop(), so the
  // next mode is marked first. If stop() fails, the live session stays current.
  // A start still in flight when the source changes resolves afterwards:
  // stop it again rather than leave the radio streaming under another mode.
  async function startReceiver(next: RadioConfig) {
    startedReceiver.current = receiverKey(next);
    startedConfig.current = next;
    receivedCustomFormat.current = next.custom;
    const request = sourceRequest.current;
    // Everything started here is reception the person chose: it resumes by
    // itself when its USB device is unplugged and plugged back in.
    await window.radio!.start(next, { reconnect: true });
    if (
      request !== sourceRequest.current ||
      pendingSource.current ||
      desiredTuning.current.mode !== 'live'
    ) {
      startedReceiver.current = '';
      await window.radio!.stop();
    }
  }
  /** The person (or an agent) starts reception: it then follows setting changes. */
  // The person's Start button and an agent's start_receiver: a failed start
  // is shown as an error and leaves the receiver unwanted, so a later setting
  // change does not start it unasked.
  async function beginReceiver(next: RadioConfig) {
    receiverWanted.current = true;
    setData(null);
    try {
      await startReceiver(next);
    } catch (e) {
      receiverWanted.current = false;
      setRadioStatus({ state: 'error', message: (e as Error).message });
      throw e;
    }
  }
  function stopReceiver() {
    receiverWanted.current = false;
    return window.radio!.stop();
  }
  // The mode last applied to the UI. A failed stop returns the packet gate to
  // it, never to the value an earlier, still pending choice had set: that
  // left the gate on Demo while the UI showed HackRF live, dropping packets.
  const appliedMode = useRef(mode);
  function applyMode(value: SourceMode) {
    appliedMode.current = value;
    setMode(value);
  }
  async function stopForMode(next: SourceMode) {
    desiredTuning.current.mode = next;
    try {
      await window.radio?.stop();
    } catch (error) {
      desiredTuning.current.mode = appliedMode.current;
      throw error;
    }
  }
  /**
   * Stops the current source for another one. Resolves whether this choice
   * is still the latest (the caller then applies it), and whether the
   * receiver hardware changes.
   */
  async function switchSource(value: SourceMode, nextBackend: Backend) {
    // Compare with the latest choice, never with this render's state: a
    // choice can be applied, or still awaiting the radio stop, before React
    // re-renders this handler. The latest choice is the one applied.
    const current = pendingSource.current ?? {
      mode: desiredTuning.current.mode,
      backend: backendRef.current,
    };
    if (value === current.mode && nextBackend === current.backend) return null;
    const request = ++sourceRequest.current;
    pendingSource.current = { mode: value, backend: nextBackend };
    const backendChanged = nextBackend !== backendRef.current;
    receiverWanted.current = false;
    // Close the packet gate before awaiting shutdown, including live-to-live
    // changes of hardware. A pending stop must never mix two radio sessions.
    try {
      if (mode === 'live') await stopForMode(backendChanged ? 'import' : value);
    } finally {
      if (request === sourceRequest.current) pendingSource.current = null;
    }
    if (request !== sourceRequest.current) return null;
    desiredTuning.current.mode = value;
    return { backendChanged };
  }
  return {
    radioStatus,
    setRadioStatus,
    spectrum,
    setData,
    packetDrops,
    receiverWanted,
    appliedMode,
    applyMode,
    stopForMode,
    switchSource,
    startReceiver,
    beginReceiver,
    stopReceiver,
    survey: {
      active: surveyActive,
      owner: surveyOwner,
      begin() {
        surveyOwner.current = true;
        receiverWanted.current = false;
        setSurveyActive(true);
      },
      end() {
        resumePacketsAt.current = Date.now();
        surveyOwner.current = false;
        setSurveyActive(false);
      },
    },
  };
}
