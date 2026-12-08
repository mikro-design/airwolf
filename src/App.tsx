import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Square, X } from 'lucide-react';
import { HelpDialog, HexFrameDialog, SettingsDialog } from './components/AppDialogs';
import Catalog from './components/Catalog';
import DataTee from './components/DataTee';
import { useSpectrum } from './lib/spectrum-store';
import Forensics from './components/Forensics';
import Inspector from './components/Inspector';
import IqCapture from './components/IqCapture';
import PacketPanel from './components/PacketPanel';
import PacketSplit from './components/PacketSplit';
import SpectrumSplit from './components/SpectrumSplit';
import StatusBar from './components/StatusBar';
import UpdateNotice from './components/UpdateNotice';
import ReportProblem from './components/ReportProblem';
import { buildRevision } from './lib/build';
import { recordProblem, watchWindowErrors } from './lib/diagnostics';
import GainControls from './components/sidebar/GainControls';
import ProtocolSettings from './components/sidebar/ProtocolSettings';
import ReceiverSource from './components/sidebar/ReceiverSource';
import SidebarNav, { type Workspace } from './components/sidebar/SidebarNav';
import TuningControls from './components/sidebar/TuningControls';
import { useAgentControl } from './hooks/useAgentControl';
import { useDialogs } from './hooks/useDialogs';
import { useDissection } from './hooks/useDissection';
import { useIqLibrary } from './hooks/useIqLibrary';
import { useLivePcap } from './hooks/useLivePcap';
import { useLiveReception } from './hooks/useLiveReception';
import { useNotice } from './hooks/useNotice';
import { usePacketFilters } from './hooks/usePacketFilters';
import { usePacketSession } from './hooks/usePacketSession';
import { useReceiverSettings } from './hooks/useReceiverSettings';
import { useTeeEnabled } from './hooks/useTeeEnabled';
import { decodeHex, needsPcapng, readPcap, writePcap, writePcapng } from './lib/capture';
import { demoFrame, demoFrames } from './lib/demo';
import { inspectedFrame } from './lib/dissection';
import type { SurveyTarget } from './lib/forensics';
import { profiles, type Profile } from './lib/protocols';
import { receiverPreset } from './lib/receiver';
import {
  demoDecoder,
  profileSampleRate,
  type Backend,
  type SourceMode,
} from './lib/receiver-config';
import type { Frame } from './lib/types';
import type { ScanProfile } from './lib/discovery';

type AppCommand =
  | 'workspace-live'
  | 'workspace-discovery'
  | 'workspace-iq'
  | 'toggle-receiver'
  | 'open-capture'
  | 'export-capture'
  | 'catalog'
  | 'data-tee'
  | 'help'
  | 'settings'
  | 'report-problem';
/** Ctrl (Windows, Linux) or ⌘ (macOS) plus these keys. The menu shows the same. */
const SHORTCUTS: Record<string, AppCommand> = {
  '1': 'workspace-live',
  '2': 'workspace-discovery',
  '3': 'workspace-iq',
  enter: 'toggle-receiver',
  o: 'open-capture',
  e: 'export-capture',
  ',': 'settings',
};

// Desktop starts idle with no fabricated traffic. Browser previews have no USB bridge.
const initialMode: SourceMode = window.radio ? 'live' : 'demo';
const initial = initialMode === 'demo' ? demoFrames() : [];

export default function App() {
  const [notice, setNotice] = useNotice();
  useEffect(watchWindowErrors, []);
  const [iqFocus, setIqFocus] = useState<{ id: string; packet: number } | null>(null);
  const [iqRetrieving, setIqRetrieving] = useState(false);
  const [workspace, setWorkspace] = useState<Workspace>('live');
  // Discovery's Sensitive mode sets the gains itself; the sidebar then hides them.
  const [discoverySensitive, setDiscoverySensitive] = useState(true);
  const surveyControls = useRef<{ start(profile?: ScanProfile): void; stop(): Promise<void> }>({
    start: () => {},
    stop: async () => {},
  });
  const registerSurveyControls = useCallback((controls: typeof surveyControls.current) => {
    surveyControls.current = controls;
  }, []);
  // An agent's start_discovery: show Discovery, then start once it is the
  // visible view (it stops any scan while hidden).
  const agentScan = useRef<{ profile?: ScanProfile } | null>(null);
  useEffect(() => {
    if (agentScan.current && workspace === 'forensics') {
      const { profile } = agentScan.current;
      agentScan.current = null;
      surveyControls.current.start(profile);
    }
  }, [workspace]);
  async function chooseWorkspace(next: Workspace) {
    try {
      await surveyControls.current.stop();
      setWorkspace(next);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  const [iqState, setIqState] = useIqLibrary(setNotice);
  const iqBusy = Boolean(iqState.active);
  const [mode, setMode] = useState<SourceMode>(initialMode);
  const [running, setRunning] = useState(false);
  const session = usePacketSession(
    initial,
    initialMode === 'live' ? 'Live capture' : 'Demo session',
  );
  const { frames, setFrames, selected, setSelected, nextId } = session;

  const rx = useReceiverSettings(mode, setNotice);
  const {
    profile,
    frequency,
    sampleRate,
    backend,
    iqConfig,
    armedMask,
    iioSettings,
    fswSettings,
    deviceSerial,
    needsDeviceSelection,
  } = rx;
  const { channel, hasParser, ble, demoProtocol, maskUnavailable } = rx.receiver;

  const filters = usePacketFilters(frames, profile.id, initialMode === 'live');
  const { changePacketFollow } = filters;
  const { livePcap, toggleLivePcap, recordLiveFrames } = useLivePcap(setNotice);
  const reception = useLiveReception({
    mode,
    setMode,
    backendRef: rx.backendRef,
    config: iqConfig,
    tuning: {
      frequency,
      sampleRate,
      following: ble.follow || ble.auxFollow,
      serial: backend === 'hackrf' ? deviceSerial : '',
    },
    onDeviceMoved: (uri) => rx.setIioSettings((settings) => ({ ...settings, uri })),
    onPackets(packets, customFormat, newlyDropped) {
      const decoded = session.decodeLive(packets, customFormat);
      recordLiveFrames(decoded, newlyDropped);
      session.appendFrames(decoded);
    },
  });
  const { radioStatus, spectrum, setData, receiverWanted, survey } = reception;
  useEffect(() => {
    if (radioStatus.state === 'error') recordProblem('receiver', radioStatus.message);
  }, [radioStatus.state, radioStatus.message]);
  // Only these values of each live frame reach App; the frame itself goes
  // straight to the spectrum view.
  const liveFrequencyHz = useSpectrum(spectrum, (d) => d?.frequencyHz);
  const liveBlePhy = useSpectrum(spectrum, (d) => d?.blePhy);

  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const selectedFrame = frames.find((f) => f.id === selected);
  const dissection = useDissection({
    frames,
    setFrames,
    selectedFrame,
    enabled: workspace === 'live',
    recency: session.dissectionRecency,
    equipmentProfiles: session.equipmentProfiles,
  });
  const selectPacket = useCallback(
    (id: number) => {
      if (id !== selected) dissection.clearFailure();
      setSelected(id);
    },
    [selected],
  );
  const inspectorFrame = useMemo(
    () => (selectedFrame ? inspectedFrame(selectedFrame) : undefined),
    [selectedFrame],
  );

  const following = mode === 'live' && ble.follow ? radioStatus.follow : undefined;
  const auxiliary = mode === 'live' && ble.auxFollow ? radioStatus.auxFollow : undefined;
  const periodic = mode === 'live' && ble.periodicFollow ? radioStatus.periodicFollow : undefined;
  const tracking = periodic ?? following ?? auxiliary;
  const displayFrequency = tracking ? tracking.frequencyHz / 1e6 : frequency;
  const liveActive = mode === 'live' && ['starting', 'streaming'].includes(radioStatus.state);
  const active = mode === 'demo' ? running : liveActive;

  useEffect(() => {
    if (mode !== 'demo' || !running || !demoProtocol) return;
    const t = setInterval(() => {
      const f = demoFrame(nextId.current++, demoProtocol!, channel ?? profile.channel ?? 15);
      session.appendFrames([f]);
    }, 450);
    return () => clearInterval(t);
  }, [mode, running, profile, channel, hasParser, demoProtocol]);

  const filterRef = useRef<HTMLInputElement>(null),
    fileRef = useRef<HTMLInputElement>(null);
  const dialogs = useDialogs(filterRef);
  const teeOn = useTeeEnabled();

  // `forProfile`: the profile being chosen, before React has applied it.
  function tune(value: number, forProfile: Profile = profile) {
    if (iqBusy) return;
    // UWB channels reach 9984 MHz; the FSW receives them.
    const highest = forProfile.id === 'uwb' ? 10000 : 6000;
    if (!Number.isFinite(value) || value < 1 || value > highest) {
      setNotice(`Choose a frequency from 1 to ${highest} MHz.`);
      rx.setFrequencyInput(frequency.toFixed(3));
      return;
    }
    rx.setFrequency(value);
    rx.setFrequencyInput(value.toFixed(3));
    if (value !== frequency) setData(null);
    if (mode === 'demo') {
      const next = receiverPreset(forProfile.id, value);
      const demo = demoDecoder(next);
      if (!demo) setRunning(false);
      session.resetSession({
        frames: demo ? demoFrames(demo, next!.channel) : [],
        nextId: 37,
        fileName: `${forProfile.short} ${next?.phy ?? 'spectrum'} sample session`,
      });
    }
  }
  async function chooseMode(value: SourceMode, nextBackend: Backend = backend) {
    if (iqBusy) return;
    const switched = await reception.switchSource(value, nextBackend);
    if (!switched) return;
    if (switched.backendChanged) rx.changeBackend(nextBackend);
    setRunning(false);
    reception.applyMode(value);
    changePacketFollow(value === 'live');
    setData(null);
    filters.clearTextFilters();
    session.resetSession(
      value === 'demo'
        ? {
            frames: demoProtocol ? demoFrames(demoProtocol, channel ?? profile.channel ?? 15) : [],
            nextId: 37,
            fileName: `${profile.short} sample session`,
          }
        : {
            frames: [],
            nextId: 1,
            fileName: value === 'live' ? 'Live capture' : 'Imported capture',
          },
    );
  }
  const recordIqRef = useRef<(seconds: number) => Promise<void>>(async () => {});
  recordIqRef.current = async (seconds) => {
    receiverWanted.current = false;
    if (mode !== 'live') await chooseMode('live');
    setData(null);
    setIqState(await window.iq!.start(iqConfig, seconds));
  };
  const recordIq = useCallback((seconds: number) => recordIqRef.current(seconds), []);
  async function chooseProfile(p: Profile) {
    if (iqBusy || survey.owner.current) return;
    rx.setSampleRate(
      profileSampleRate(
        p.id,
        p.id === 'ble' &&
          backend === 'hackrf' &&
          (rx.bleFollow || rx.bleAuxFollow || rx.blePeriodicFollow),
      ),
    );
    if (p.id === 'lte') {
      rx.setLteBand(3);
      rx.setLteUplink(false);
    }
    rx.setProfile(p);
    dialogs.setCatalog(false);
    tune(p.frequency, p);
    setRunning(false);
    filters.clearTextFilters();
    if (mode === 'demo') {
      const next = receiverPreset(p.id, p.frequency);
      const demo = demoDecoder(next);
      session.resetSession({
        frames: demo ? demoFrames(demo, next!.channel) : [],
        nextId: 37,
        fileName: `${p.short} sample session`,
      });
    }
  }
  async function toggleCapture() {
    if (iqBusy) return;
    if (mode === 'demo') {
      if (!demoProtocol) {
        setNotice(
          'This profile has no demo decoder yet. Use live spectrum or choose a parser-enabled profile.',
        );
        return;
      }
      if (!running) changePacketFollow(true);
      setRunning(!running);
      return;
    }
    if (mode === 'import') {
      setNotice('Imported captures are static. Choose a receiver input for streaming.');
      return;
    }
    if (!window.radio) {
      setNotice('Live reception is available in the desktop app.');
      return;
    }
    try {
      if (receiverWanted.current || liveActive) await reception.stopReceiver();
      else await reception.beginReceiver(iqConfig);
    } catch (e) {
      // beginReceiver has already shown a failed start; a failed stop shows here.
      receiverWanted.current = false;
      reception.setRadioStatus({ state: 'error', message: (e as Error).message });
    }
  }
  /** Stops reception for a static capture and shows it. */
  async function showImported(next: { frames: Frame[]; fileName: string; selected?: number }) {
    receiverWanted.current = false;
    await reception.stopForMode('import');
    setRunning(false);
    reception.applyMode('import');
    setData(null);
    session.resetSession({ ...next, nextId: next.frames.length + 1 });
    filters.clearTextFilters();
  }
  async function importCapture(file?: File) {
    if (!file || iqBusy) return;
    try {
      if (file.size > 32 * 1024 * 1024)
        throw new Error('File exceeds 32 MB. Split the capture before import.');
      const report = { truncatedBytes: 0 };
      const loaded = readPcap(await file.arrayBuffer(), profile.id === 'zigbee', report);
      await surveyControls.current.stop();
      setWorkspace('live');
      await showImported({ frames: loaded, fileName: file.name });
      changePacketFollow(false);
      setNotice(
        `Imported ${loaded.length} frames. Radio metadata is shown when the capture supplies it.${report.truncatedBytes ? ` The file ends partway through a record; its last ${report.truncatedBytes} bytes were ignored.` : ''}`,
      );
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }
  async function importHex() {
    try {
      const f = decodeHex(dialogs.hex.input, dialogs.hex.protocol, 1);
      await showImported({ frames: [f], fileName: 'Raw frame', selected: 1 });
      dialogs.hex.close();
      dialogs.hex.setError('');
    } catch (e) {
      dialogs.hex.setError((e as Error).message);
    }
  }
  function exportCapture() {
    const { filtered } = filters;
    try {
      // Classic PCAP when the set shares one link type; PCAPNG when it mixes them.
      const pcapng = needsPcapng(filtered);
      const bytes = pcapng ? writePcapng(filtered) : writePcap(filtered);
      const url = URL.createObjectURL(
        new Blob([bytes.buffer as ArrayBuffer], {
          type: pcapng ? 'application/x-pcapng' : 'application/vnd.tcpdump.pcap',
        }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `airwolf-${mode}-${Date.now()}.${pcapng ? 'pcapng' : 'pcap'}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(
        `Exported ${filtered.length} visible frames${mode === 'demo' ? ' (synthetic demo)' : ''}${pcapng ? ' as PCAPNG, one interface per link type' : ''}.${!pcapng && filtered[0]?.protocol === 'ble' ? (new DataView(bytes.buffer).getUint32(20, true) === 256 ? (filtered.some((f) => f.bleRole === 'periodic-advertising') ? ' BLE radio subtype retained. PCAP does not retain periodic CRC init or event counters; use SigMF for complete IQ context.' : ' BLE radio metadata retained; include CONNECT_IND when exporting connection traffic for CRC context.') : ' BLE radio metadata was unavailable; exported raw link-layer frames.') : ''}`,
      );
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  // Discovery takes the radio: a scan is a new live session.
  async function beginSurvey() {
    survey.begin();
    setRunning(false);
    // Frames from an imported or demo session must not mix with what the scan receives.
    if (reception.appliedMode.current !== 'live')
      session.resetSession({ frames: [], nextId: 1, fileName: 'Live capture' });
    await reception.stopForMode('live');
    reception.applyMode('live');
    setData(null);
  }
  // Opens a Discovery result in Live analysis with its exact receiver configuration.
  async function openSurveyResult(target: SurveyTarget) {
    receiverWanted.current = false;
    await chooseMode('live');
    await chooseProfile(profiles.find((p) => p.id === target.protocol)!);
    if (target.protocol === 'lte') {
      rx.setLteBand(target.lteBand ?? rx.lteBand);
      rx.setLteUplink(false);
    }
    if (target.protocol === 'ble') {
      rx.setBleFollow(false);
      rx.setBleAuxFollow(false);
      rx.setBlePeriodicFollow(false);
      if (target.config.decoder === 'none') {
        rx.setBleAddress('');
        rx.setBleInit('');
        rx.setBleAuxiliary(false);
      }
    }
    rx.setFrequency(target.config.frequency);
    rx.setFrequencyInput(target.config.frequency.toFixed(3));
    rx.setSampleRate(target.config.sampleRate);
    if (target.config.blePhy)
      rx.setBlePrimaryPhy(target.config.blePhy === 'coded' ? 'coded' : '1m');
    session.replaceFrames([]);
    setSelected(null);
    setData(null);
    // The scan row holds the radio it was scanned with; open it on the
    // receiver selected now.
    const current = rx.backendRef.current;
    if (current === 'pluto' && !iioSettings.uri)
      throw new Error('Choose a Pluto receiver before opening this result');
    if (current === 'fsw' && !fswSettings.host)
      throw new Error('Connect to the FSW before opening this result');
    const radio = {
      serial: current === 'hackrf' ? deviceSerial || undefined : undefined,
      iio: current === 'pluto' ? iioSettings : undefined,
      fsw: current === 'fsw' ? fswSettings : undefined,
    };
    // Same receiver: keep the scan's own gain (Find activity sets it per
    // emission). Another receiver: use its sidebar settings.
    const same = (target.config.backend ?? 'hackrf') === current;
    await reception.startReceiver(
      same
        ? { ...target.config, ...radio }
        : {
            ...target.config,
            backend: current,
            ...radio,
            lna: rx.lna,
            vga: rx.vga,
            amp: current === 'hackrf' && rx.amp ? true : undefined,
            antennaPower: current === 'hackrf' && rx.antennaPower ? true : undefined,
          },
    );
    receiverWanted.current = true;
    setWorkspace('live');
  }
  useAgentControl({
    mode,
    backend,
    profile,
    frequency,
    sampleRate,
    lna: rx.lna,
    vga: rx.vga,
    amp: rx.amp,
    esb: rx.esbUi,
    bleAddress: rx.bleAddress,
    bleInit: rx.bleInit,
    bleDiscover: rx.bleDiscover,
    radioStatus,
    liveActive,
    iqBusy,
    surveyOwner: survey.owner,
    needsDeviceSelection,
    armedMask,
    maskUnavailable,
    maskTakes: iqState.maskTakes ?? 0,
    config: iqConfig,
    say: setNotice,
    startDiscovery: async (profile?: ScanProfile) => {
      if (workspace === 'forensics') surveyControls.current.start(profile);
      else {
        agentScan.current = { profile };
        setWorkspace('forensics');
      }
    },
    stopDiscovery: () => surveyControls.current.stop(),
    chooseProfile,
    chooseMode,
    tune,
    setSampleRate: rx.setSampleRate,
    clearSpectrum: () => setData(null),
    setLna: rx.setLna,
    setVga: rx.setVga,
    setAmp: rx.setAmp,
    setEsb: rx.setEsbUi,
    setBleConnection: (connection) => {
      // As loading a connection in the BLE panel: fixed channel, connection data.
      rx.setBleAddress(connection?.address ?? '');
      rx.setBleInit(connection?.crcInit ?? '');
      rx.setBleAuxiliary(false);
      rx.setBleDiscover(!connection);
    },
    setMask: rx.setMask,
    beginReceiver: reception.beginReceiver,
    stopReceiver: reception.stopReceiver,
    recordIq: (seconds) => recordIqRef.current(seconds),
  });

  const primaryDisabled =
    iqBusy || ((mode === 'live' || workspace === 'forensics') && !active && needsDeviceSelection);
  /** The sidebar's primary button: start/stop the receiver, the demo or a Discovery scan. */
  function primaryAction() {
    if (workspace === 'forensics') {
      if (survey.active) void surveyControls.current.stop().catch((e) => setNotice(e.message));
      else surveyControls.current.start();
    } else void toggleCapture();
  }
  // Commands from the keyboard and the application menu.
  const commandRef = useRef<(command: AppCommand) => void>(() => {});
  commandRef.current = (command) => {
    switch (command) {
      case 'workspace-live':
        return void chooseWorkspace('live');
      case 'workspace-discovery':
        if (!iqBusy) void chooseWorkspace('forensics');
        return;
      case 'workspace-iq':
        setIqFocus(null);
        return void chooseWorkspace('iq');
      case 'toggle-receiver':
        if (
          !primaryDisabled &&
          (workspace === 'forensics' || (workspace === 'live' && mode !== 'import'))
        )
          primaryAction();
        return;
      case 'open-capture':
        if (!iqBusy && !survey.active) fileRef.current?.click();
        return;
      case 'export-capture':
        if (workspace === 'live' && filters.filtered.length) exportCapture();
        return;
      case 'catalog':
        return dialogs.setCatalog(true);
      case 'data-tee':
        return dialogs.setTeeOpen(true);
      case 'help':
        return dialogs.setHelp(true);
      case 'settings':
        return dialogs.setSettingsOpen(true);
      case 'report-problem':
        return dialogs.setReportOpen(true);
    }
  };
  useEffect(() => {
    // The menu shows the same keys. Whichever of window and menu sees a key
    // second must not repeat it: a doubled Enter would start then stop.
    let lastKey = { command: '', at: 0 };
    const key = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const command = SHORTCUTS[event.key.toLowerCase()];
      if (!command) return;
      event.preventDefault();
      if (event.repeat) return;
      lastKey = { command, at: performance.now() };
      commandRef.current(command);
    };
    window.addEventListener('keydown', key);
    const unsubscribe = window.appMenu?.onCommand((command) => {
      if (command === lastKey.command && performance.now() - lastKey.at < 500) return;
      commandRef.current(command as AppCommand);
    });
    return () => {
      window.removeEventListener('keydown', key);
      unsubscribe?.();
    };
  }, []);

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Receiver settings">
        <SidebarNav
          workspace={workspace}
          iqBusy={iqBusy}
          surveyActive={survey.active}
          teeOn={teeOn}
          onHelp={() => dialogs.setHelp(true)}
          onWorkspace={(next) => void chooseWorkspace(next)}
          onIqWorkspace={() => {
            // View IQ targets one frame; opening the workspace directly shows the newest take.
            setIqFocus(null);
            void chooseWorkspace('iq');
          }}
          onOpenCapture={() => fileRef.current?.click()}
          onCatalog={() => dialogs.setCatalog(true)}
          onTee={() => dialogs.setTeeOpen(true)}
          onSettings={() => dialogs.setSettingsOpen(true)}
        />
        <div className="receiver-scroll">
          <fieldset className="receiver-locked" disabled={iqBusy || survey.active}>
            <ReceiverSource
              rx={rx}
              mode={mode}
              receiving={liveActive || survey.active}
              onSource={(value, nextBackend) =>
                void chooseMode(value, nextBackend).catch((error) =>
                  reception.setRadioStatus({ state: 'error', message: error.message }),
                )
              }
            />
            {/* A scan chooses its own tunings: protocol, frequency and rate do not apply. */}
            {workspace !== 'forensics' && (
              <>
                <TuningControls
                  rx={rx}
                  onProfile={(p) => void chooseProfile(p)}
                  onTune={tune}
                  onSampleRate={(rate) => {
                    rx.setSampleRate(rate);
                    setData(null);
                  }}
                />
                <ProtocolSettings
                  rx={rx}
                  iqBusy={iqBusy}
                  spectrum={spectrum}
                  selectedFrame={selectedFrame}
                  addressFilter={filters.addressFilter}
                  onAddressFilter={filters.setAddressFilter}
                  onKeysChanged={dissection.keysChanged}
                  onTune={tune}
                  onNotice={setNotice}
                />
              </>
            )}
            {workspace === 'forensics' && (
              <p className="tuning-note">
                A scan chooses its own tunings across the bands selected on the right.
                {backend === 'hackrf' &&
                  (discoverySensitive
                    ? ' Sensitive sets the gains for each tuning; turn it off to use your own.'
                    : ' It uses the gains below.')}
              </p>
            )}
          </fieldset>
        </div>
        {/* Gains stay beside Start/Stop, outside the scrolling settings: they are what
            people change while receiving. */}
        {backend === 'hackrf' && !(workspace === 'forensics' && discoverySensitive) && (
          <fieldset className="receiver-locked receiver-gains" disabled={iqBusy || survey.active}>
            <GainControls rx={rx} />
          </fieldset>
        )}
        {/* Discovery (Find signals) and IQ Capture (Record IQ) have their own primary action. */}
        {workspace === 'live' && mode !== 'import' && (
          <div className="receiver-actions">
            {' '}
            <button className="button primary" disabled={primaryDisabled} onClick={primaryAction}>
              {active ? (
                mode === 'demo' ? (
                  <Pause size={14} />
                ) : (
                  <Square size={13} />
                )
              ) : (
                <Play size={14} />
              )}{' '}
              {active
                ? mode === 'demo'
                  ? 'Pause demo'
                  : 'Stop receiver'
                : mode === 'demo'
                  ? 'Run demo'
                  : 'Start receiver'}
            </button>
          </div>
        )}
        {workspace === 'live' && mode === 'live' && (
          <p className="tuning-note">Receiver changes briefly restart reception.</p>
        )}
      </aside>
      <Forensics
        visible={workspace === 'forensics'}
        config={iqConfig}
        onControls={registerSurveyControls}
        onSensitive={setDiscoverySensitive}
        onBegin={beginSurvey}
        onEnd={survey.end}
        onOpen={openSurveyResult}
      />
      {workspace === 'forensics' ? null : workspace === 'iq' ? (
        <IqCapture
          keyRevision={dissection.keyRevision}
          state={iqState}
          focus={iqFocus}
          config={iqConfig}
          onNotice={setNotice}
          onRecord={recordIq}
        />
      ) : (
        <SpectrumSplit
          spectrum={{
            frequency:
              mode === 'live' && (ble.follow || ble.auxFollow) && liveFrequencyHz !== undefined
                ? liveFrequencyHz / 1e6
                : frequency,
            sampleRate,
            profile: profile.id,
            blePhy: liveBlePhy ?? (rx.receiver.bleDataChannel ? rx.blePhy : rx.blePrimaryPhy),
            channelGuide: rx.widebandGuide,
            running: active,
            mode,
            store: spectrum,
            selected: selectedFrame,
            onTune: tune,
            mask: window.radio
              ? {
                  config: armedMask ?? null,
                  unavailable: maskUnavailable,
                  takes: iqState.maskTakes ?? 0,
                  error: iqState.maskError,
                  onChange: rx.setMask,
                }
              : undefined,
          }}
        >
          <PacketSplit expanded={inspectorExpanded} onResize={() => setInspectorExpanded(false)}>
            <PacketPanel
              rx={rx}
              mode={mode}
              frames={frames}
              filters={filters}
              filterRef={filterRef}
              selectedFrame={selectedFrame}
              timeOrigin={session.captureOrigin.current ?? 0}
              onSelect={selectPacket}
              active={active}
              liveActive={liveActive}
              spectrum={spectrum}
              displayFrequency={displayFrequency}
              packetDrops={reception.packetDrops}
              frameHistory={session.frameHistory}
              onFrameHistory={(limit) => session.chooseFrameHistory(limit, mode === 'import')}
              livePcap={livePcap}
              onToggleLivePcap={toggleLivePcap}
              onHex={dialogs.hex.show}
              onClear={() => {
                setFrames([]);
                setSelected(null);
                changePacketFollow(mode !== 'import');
              }}
              onExport={exportCapture}
              onDemo={() => void chooseMode('demo')}
            />
            <Inspector
              expanded={inspectorExpanded}
              onExpand={() => setInspectorExpanded(!inspectorExpanded)}
              frame={inspectorFrame}
              loading={dissection.loading}
              onNotice={setNotice}
              iqRetrieving={iqRetrieving}
              onViewIq={
                selectedFrame?.iqRef && window.iq
                  ? async () => {
                      setIqRetrieving(true);
                      try {
                        const focus = await window.iq!.frame(selectedFrame.iqRef!);
                        setIqState(await window.iq!.list());
                        setIqFocus(focus);
                        setWorkspace('iq');
                      } catch (e) {
                        setNotice((e as Error).message);
                      } finally {
                        setIqRetrieving(false);
                      }
                    }
                  : undefined
              }
              decodeStatus={dissection.status}
              onRetry={dissection.status ? dissection.retry : undefined}
            />
          </PacketSplit>
        </SpectrumSplit>
      )}
      <StatusBar
        rx={rx}
        mode={mode}
        active={active}
        running={running}
        fileName={session.fileName}
        radioStatus={radioStatus}
        following={following}
        auxiliary={auxiliary}
        periodic={periodic}
        displayFrequency={displayFrequency}
      />
      <input
        hidden
        ref={fileRef}
        type="file"
        accept=".pcap,.pcapng,.cap"
        onChange={(e) => void importCapture(e.target.files?.[0])}
      />
      {notice && (
        <div className="toast" role="status">
          <span>{notice}</span>
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => setNotice('')}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <UpdateNotice />
      {dialogs.reportOpen && (
        <ReportProblem
          view={{
            build: buildRevision,
            workspace: { live: 'Live analysis', forensics: 'Discovery', iq: 'IQ Capture' }[
              workspace
            ],
            source: mode,
            backend,
            protocol: profile.short,
            frequencyMHz: frequency,
            sampleRateMSps: sampleRate,
            receiver: { state: radioStatus.state, message: radioStatus.message },
            frames: frames.length,
            viewport: `${window.innerWidth}×${window.innerHeight}`,
          }}
          onClose={() => dialogs.setReportOpen(false)}
        />
      )}
      {dialogs.teeOpen && <DataTee onClose={() => dialogs.setTeeOpen(false)} />}
      {dialogs.catalog && (
        <Catalog
          onClose={() => dialogs.setCatalog(false)}
          onSelect={(p) => void chooseProfile(p)}
        />
      )}
      {dialogs.hex.open && (
        <HexFrameDialog
          input={dialogs.hex.input}
          protocol={dialogs.hex.protocol}
          error={dialogs.hex.error}
          onInput={dialogs.hex.setInput}
          onProtocol={dialogs.hex.setProtocol}
          onDecode={() => void importHex()}
          onClose={dialogs.hex.close}
        />
      )}
      {dialogs.help && <HelpDialog onClose={() => dialogs.setHelp(false)} />}
      {dialogs.settingsOpen && (
        <SettingsDialog
          frameHistory={session.frameHistory}
          onFrameHistory={(limit) => session.chooseFrameHistory(limit, mode === 'import')}
          onTee={
            window.tee
              ? () => {
                  dialogs.setSettingsOpen(false);
                  dialogs.setTeeOpen(true);
                }
              : undefined
          }
          onHelp={() => {
            dialogs.setSettingsOpen(false);
            dialogs.setHelp(true);
          }}
          onClose={() => dialogs.setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
