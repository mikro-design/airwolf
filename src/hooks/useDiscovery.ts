// Runs Find signals: owns the discovery runner (src/lib/discovery.ts), its
// state as it develops, starting, finishing and stopping it, and the data tee
// copy of the report. Stops when the view is hidden or unmounted.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Region } from '../lib/bandplan';
import { compare, loadBaseline } from '../lib/baseline';
import { scanReportText } from '../lib/scan-report';
import type { NativePacket } from '../lib/types';
import { activityReport } from '../lib/activity-report';
import {
  Discovery as Runner,
  type DiscoveryOptions,
  type DiscoveryState,
  type ScanProfile,
} from '../lib/discovery';
import type { SurveyTarget } from '../lib/forensics';
import type { SweepPreset } from '../lib/sweep';

/** The scan options chosen in the controls; the band plan is remembered. */
export function useDiscoveryOptions() {
  const [preset, setPreset] = useState<SweepPreset>('all');
  const [seconds, setSeconds] = useState(10);
  const [verify, setVerify] = useState(true);
  const [sensitive, setSensitive] = useState(true);
  const [nrSearch, setNrSearch] = useState(false);
  const [wifi5Search, setWifi5Search] = useState(false);
  const [profile, setProfile] = useState<ScanProfile>('normal');
  const [region, setRegion] = useState<Region>(() => {
    try {
      return localStorage.getItem('airwolf.bandPlan') === 'US' ? 'US' : 'EU';
    } catch {
      return 'EU';
    }
  });
  const chooseRegion = (r: Region) => {
    setRegion(r);
    try {
      localStorage.setItem('airwolf.bandPlan', r);
    } catch {
      // Not remembered; the choice still applies.
    }
  };
  return {
    preset,
    setPreset,
    seconds,
    setSeconds,
    verify,
    setVerify,
    sensitive,
    setSensitive,
    nrSearch,
    setNrSearch,
    wifi5Search,
    setWifi5Search,
    profile,
    setProfile,
    region,
    chooseRegion,
  };
}

export type DiscoveryChoices = ReturnType<typeof useDiscoveryOptions>;

export function useDiscovery({
  visible,
  options,
  onBegin,
  onEnd,
  onOpen,
  onControls,
}: {
  visible: boolean;
  options: Omit<DiscoveryOptions, 'region'> & { region: Region };
  onBegin(): Promise<void>;
  onEnd(): void;
  onOpen(target: SurveyTarget): Promise<void>;
  onControls(controls: { start(profile?: ScanProfile): void; stop(): Promise<void> }): void;
}) {
  const { preset, seconds, verify, sensitive, base, region, nrSearch, wifi5Search, profile } =
    options;
  const [state, setState] = useState<DiscoveryState | null>(null);
  const [error, setError] = useState('');
  const runner = useRef<Runner | null>(null);
  // The last run's valid frames, for its PCAP (kept after the run ends).
  const packets = useRef<readonly NativePacket[]>([]);
  const completion = useRef<Promise<unknown> | null>(null);
  const callbacks = useRef({ onBegin, onEnd, onOpen });
  callbacks.current = { onBegin, onEnd, onOpen };
  // Whether a run is in progress, as state: the runner ref alone does not
  // re-render when a run ends.
  const [active, setActive] = useState(false);
  const running = active && (state?.phase === 'sweeping' || state?.phase === 'verifying');

  // Data tee: the report as it develops, at most every 2 s, and when the
  // phase changes (a finished or stopped run is always sent).
  const teeSent = useRef({ at: 0, phase: '' });
  useEffect(() => {
    if (!state || !window.tee) return;
    const now = Date.now();
    const last = teeSent.current;
    if (state.phase === last.phase && now - last.at < 2000) return;
    teeSent.current = { at: now, phase: state.phase };
    const baseline = loadBaseline();
    window.tee
      .finding({
        ...activityReport(state, region, baseline),
        textReport: scanReportText(state, {
          changes: baseline ? compare(baseline, state) : null,
          baselineAt: baseline?.recordedAt,
        }),
      })
      .catch(() => {});
  }, [state, region]);
  const finish = useCallback(() => runner.current?.finish(), []);
  const stop = useCallback(async () => {
    await runner.current?.stop();
    await completion.current;
  }, []);
  const start = useCallback(
    (override?: ScanProfile) => {
      if (runner.current) return;
      if (!window.radio) {
        setError('Connect a HackRF, Pluto or FSW in the desktop app to find signals.');
        return;
      }
      const vendors = window.dissector?.vendors?.bind(window.dissector);
      const discovery = new Runner(window.radio, setState, vendors);
      runner.current = discovery;
      packets.current = discovery.packets;
      setActive(true);
      setError('');
      setState(null);
      completion.current = (async () => {
        try {
          await callbacks.current.onBegin();
          await discovery.run({
            preset,
            seconds,
            verify,
            sensitive,
            base,
            region,
            nrSearch,
            wifi5Search,
            profile: override ?? profile,
          });
        } catch (e) {
          setError((e as Error).message);
          await discovery.stop().catch(() => {});
        } finally {
          runner.current = null;
          setActive(false);
          callbacks.current.onEnd();
        }
      })();
    },
    [preset, seconds, verify, sensitive, base, region, nrSearch, wifi5Search, profile],
  );
  useEffect(() => {
    onControls({ start, stop });
  }, [onControls, start, stop]);
  useEffect(() => {
    if (!visible) void stop();
  }, [visible, stop]);
  useEffect(
    () => () => {
      void stop();
    },
    [stop],
  );
  /** Stop finding signals and open a target in Live analysis. */
  const open = (target: SurveyTarget) =>
    void (async () => {
      await stop();
      await callbacks.current.onOpen(target);
    })().catch((e) => setError(e.message));
  const scanPackets = useCallback(() => packets.current, []);
  return { state, running, error, setError, start, stop, finish, open, scanPackets };
}
