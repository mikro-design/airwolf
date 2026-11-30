import { useEffect, useRef } from 'react';
import { agentProtocols, maskChange, receiverChange, recordSeconds } from '../lib/agent-control';
import { profiles, type Profile } from '../lib/protocols';
import type { Backend, SourceMode } from '../lib/receiver-config';
import type { RadioConfig, RadioStatus, TeeControlRequest } from '../lib/types';

/** What the agent handler reads and does, taken from the latest render. */
export interface AgentSession {
  mode: SourceMode;
  backend: Backend;
  profile: Profile;
  frequency: number;
  sampleRate: number;
  lna: number;
  vga: number;
  amp: boolean;
  radioStatus: RadioStatus;
  liveActive: boolean;
  iqBusy: boolean;
  /** Discovery or Forensics owns the radio while it scans. */
  surveyOwner: { current: boolean };
  needsDeviceSelection: boolean;
  armedMask: RadioConfig['mask'] | undefined;
  maskUnavailable: string | undefined;
  maskTakes: number;
  config: RadioConfig;
  say(text: string): void;
  chooseProfile(profile: Profile): Promise<void>;
  chooseMode(mode: 'live'): Promise<void>;
  tune(frequency: number): void;
  setSampleRate(rate: number): void;
  clearSpectrum(): void;
  setLna(value: number): void;
  setVga(value: number): void;
  setAmp(value: boolean): void;
  setMask(mask: RadioConfig['mask'] | null): void;
  beginReceiver(config: RadioConfig): Promise<void>;
  stopReceiver(): Promise<void>;
  recordIq(seconds: number): Promise<void>;
}

/**
 * Agent radio control (opt-in in the Data tee panel): each request is
 * applied like the person's own clicks, and said in the notice bar.
 */
export function useAgentControl(session: AgentSession) {
  const latest = useRef(session);
  latest.current = session;
  // A protocol change retunes to that protocol's frequency; an agent's own
  // frequency is applied once the new protocol is in place.
  const pendingTune = useRef<number | null>(null);
  useEffect(() => {
    const f = pendingTune.current;
    if (f === null) return;
    pendingTune.current = null;
    session.tune(f);
  }, [session.profile]);
  useEffect(
    () =>
      window.tee?.onControl?.((request) =>
        handleAgentRequest(request, latest.current, pendingTune),
      ),
    [],
  );
}

async function handleAgentRequest(
  { action, args }: TeeControlRequest,
  s: AgentSession,
  pendingTune: { current: number | null },
): Promise<unknown> {
  const settings = () => ({
    mode: s.mode,
    backend: s.backend,
    protocol: s.profile.id,
    frequencyMHz: s.frequency,
    sampleRateMsps: s.sampleRate,
    ...(s.backend === 'hackrf' ? { lnaDb: s.lna, vgaDb: s.vga, amp: s.amp } : {}),
    receiver: s.radioStatus,
    running: s.liveActive,
    recording: s.iqBusy,
    scanning: s.surveyOwner.current,
    radioSelected: !s.needsDeviceSelection,
    mask: s.armedMask ? { ...s.armedMask, points: s.armedMask.points.length } : null,
    maskTakes: s.maskTakes,
    protocols: agentProtocols(),
  });
  if (action === 'state') return settings();
  if (!window.radio) throw new Error('Live reception is available in the desktop app');
  if (s.iqBusy) throw new Error('An IQ take is recording in Airwolf; wait until it ends');
  if (s.surveyOwner.current)
    throw new Error('A Discovery or Forensics scan is running in Airwolf; wait or ask the person');
  const say = (text: string) => s.say(`An agent ${text} (Data tee → agent control).`);
  if (action === 'set_receiver') {
    const change = receiverChange(args, s.backend, s.profile.id);
    if (change.protocol && change.protocol !== s.profile.id) {
      const p = profiles.find((x) => x.id === change.protocol)!;
      await s.chooseProfile(p);
      if (change.frequency !== undefined) pendingTune.current = change.frequency;
    } else if (change.frequency !== undefined) s.tune(change.frequency);
    if (change.sampleRate !== undefined) {
      s.setSampleRate(change.sampleRate);
      s.clearSpectrum();
    }
    if (change.lna !== undefined) s.setLna(change.lna);
    if (change.vga !== undefined) s.setVga(change.vga);
    if (change.amp !== undefined) s.setAmp(change.amp);
    say(
      `set ${[
        change.protocol && `protocol ${change.protocol}`,
        change.frequency !== undefined && `${change.frequency} MHz`,
        change.sampleRate !== undefined && `${change.sampleRate} MS/s`,
        change.lna !== undefined && `LNA ${change.lna} dB`,
        change.vga !== undefined && `VGA ${change.vga} dB`,
        change.amp !== undefined && `RF amp ${change.amp ? 'on' : 'off'}`,
      ]
        .filter(Boolean)
        .join(', ')}`,
    );
    return {
      applied: change,
      note: s.liveActive
        ? 'The running receiver restarts with these settings within a second.'
        : 'Not receiving: call start_receiver.',
    };
  }
  if (action === 'start_receiver') {
    if (s.liveActive) return { running: true, note: 'Already receiving' };
    if (s.needsDeviceSelection)
      throw new Error('No radio is selected in Airwolf; ask the person to choose one');
    if (s.mode !== 'live') await s.chooseMode('live');
    say(`started the receiver: ${s.profile.short}, ${s.frequency} MHz`);
    await s.beginReceiver(s.config);
    return { running: true };
  }
  if (action === 'stop_receiver') {
    await s.stopReceiver();
    say('stopped the receiver');
    return { running: false };
  }
  if (action === 'record_iq') {
    const seconds = recordSeconds(args);
    if (s.needsDeviceSelection)
      throw new Error('No radio is selected in Airwolf; ask the person to choose one');
    say(`is recording ${seconds} s of IQ`);
    await s.recordIq(seconds);
    return { recording: true, seconds, note: 'The take appears in iq_takes when it ends.' };
  }
  if (action === 'set_mask') {
    const next = maskChange(args, s.frequency, s.sampleRate);
    s.setMask(next);
    say(next ? `armed a mask trigger at ${next.points[0][1]} dBFS` : 'disarmed the mask trigger');
    return next
      ? {
          armed: !s.maskUnavailable,
          ...(s.maskUnavailable ? { note: s.maskUnavailable } : {}),
          lowHz: next.points[0][0],
          highHz: next.points[1][0],
          levelDbfs: next.points[0][1],
          preMs: next.preMs,
          postMs: next.postMs,
        }
      : { armed: false };
  }
  throw new Error(`Unknown control action ${action}`);
}
