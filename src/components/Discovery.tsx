// Find signals: scan controls, progress, what the decoders confirmed, changes
// since the baseline and all detected energy. useDiscovery runs the scan.
import { useCallback, useEffect, useState } from 'react';
import {
  activityCsv,
  activityReport,
  devicesCsv,
  sortEmissions,
  type ReportSort,
} from '../lib/activity-report';
import type { Region } from '../lib/bandplan';
import { scanPcap, scanReportText } from '../lib/scan-report';
import { compare, loadBaseline, saveBaseline, snapshot, type Baseline } from '../lib/baseline';
import type { DiscoveryState, ScanProfile } from '../lib/discovery';
import type { SurveyTarget } from '../lib/forensics';
import type { Emission } from '../lib/sweep';
import type { RadioConfig } from '../lib/types';
import { useDiscovery, useDiscoveryOptions } from '../hooks/useDiscovery';
import DiscoveryControls from './discovery/DiscoveryControls';
import DiscoveryProgress from './discovery/DiscoveryProgress';
import DiscoveryFindings from './discovery/DiscoveryFindings';
import DeviceInventory from './discovery/DeviceInventory';
import BaselineChanges from './discovery/BaselineChanges';
import DetectedEnergy from './discovery/DetectedEnergy';

interface Props {
  visible: boolean;
  config: RadioConfig;
  onBegin(): Promise<void>;
  onEnd(): void;
  onOpen(target: SurveyTarget): Promise<void>;
  onControls(controls: { start(profile?: ScanProfile): void; stop(): Promise<void> }): void;
  /** Whether Sensitive mode (gains set per tuning) is chosen. */
  onSensitive?(sensitive: boolean): void;
}

export default function Discovery({
  visible,
  config,
  onBegin,
  onEnd,
  onOpen,
  onControls,
  onSensitive,
}: Props) {
  const choices = useDiscoveryOptions();
  useEffect(() => onSensitive?.(choices.sensitive), [choices.sensitive, onSensitive]);
  // Kept while the view is hidden.
  const [showSpurs, setShowSpurs] = useState(false);
  const [sort, setSort] = useState<ReportSort>('frequency');
  const [activeOnly, setActiveOnly] = useState(false);
  const [showEnergy, setShowEnergy] = useState(false);
  const [baseline, setBaseline] = useState<Baseline | null>(loadBaseline);
  const { region, setProfile } = choices;
  // An agent's start may name a profile: the controls show the one running.
  const registerControls = useCallback(
    (controls: { start(profile?: ScanProfile): void; stop(): Promise<void> }) =>
      onControls({
        start: (profile) => {
          if (profile) setProfile(profile);
          controls.start(profile);
        },
        stop: controls.stop,
      }),
    [onControls, setProfile],
  );
  const { state, running, error, setError, start, stop, finish, open, scanPackets } = useDiscovery({
    visible,
    options: { ...choices, base: config },
    onBegin,
    onEnd,
    onOpen,
    onControls: registerControls,
  });

  if (!visible) return null;
  const all = state?.emissions ?? [];
  const spurs = all.filter((e) => e.spur).length;
  const emissions = showSpurs ? all : all.filter((e) => !e.spur);
  const confirmedEmissions = emissions.filter((e) =>
    e.candidates.some((c) => state?.confirmed.has(c.group)),
  ).length;
  const changes = baseline && state ? compare(baseline, state) : null;
  const newKeys = new Set(changes?.newSignals.map((s) => s.key));
  const deviceChanges = new Map<string, string>([
    ...(changes?.newDevices.map((d): [string, string] => [d.key, 'New']) ?? []),
    ...(changes?.changedDevices.map((d): [string, string] => [d.key, 'Changed']) ?? []),
  ]);
  const energyChange = new Map<string, string>([
    ...(changes?.newEnergy.map((e): [string, string] => [e.id, 'New']) ?? []),
    ...(changes?.stronger.map((s): [string, string] => [
      s.emission.id,
      `+${s.byDb.toFixed(0)} dB`,
    ]) ?? []),
  ]);
  const keep = (next: Baseline | null) => {
    setBaseline(next);
    if (!saveBaseline(next)) setError('The baseline could not be stored on this computer.');
  };
  return (
    <>
      <DiscoveryControls
        choices={choices}
        backend={config.backend}
        state={state}
        running={running}
        onSave={() => state && save(state, region, baseline)}
        onCsv={() => state && saveCsv(sortEmissions(emissions, sort), state, region)}
        onDevicesCsv={() =>
          state &&
          download(
            new Blob([devicesCsv(state.devices)], { type: 'text/csv' }),
            `airwolf-devices-${Date.now()}.csv`,
          )
        }
        onPcap={() => {
          const pcap = scanPcap(scanPackets());
          if (!pcap.bytes) {
            setError('No frame of this scan has a PCAP link type (GPS, DSRC and ESB have none).');
            return;
          }
          download(
            new Blob([pcap.bytes], { type: 'application/x-pcapng' }),
            `airwolf-scan-${Date.now()}.pcapng`,
          );
        }}
        onTextReport={() =>
          state &&
          download(
            new Blob(
              [
                scanReportText(state, {
                  changes,
                  baselineAt: baseline ? new Date(baseline.recordedAt).toLocaleString() : undefined,
                }),
              ],
              { type: 'text/plain' },
            ),
            `airwolf-scan-${Date.now()}.txt`,
          )
        }
        onBaseline={() => state && keep(snapshot(state))}
        onFinish={finish}
        onStop={() => void stop()}
        onStart={() => start()}
      />
      <DiscoveryProgress
        state={state}
        emissions={emissions}
        confirmedEmissions={confirmedEmissions}
        spurs={spurs}
        showSpurs={showSpurs}
        onShowSpurs={setShowSpurs}
      />
      {error && (
        <p className="forensics-error" role="alert">
          {error}
        </p>
      )}
      <DeviceInventory state={state} onOpen={open} changes={deviceChanges} />
      <DiscoveryFindings
        state={state}
        emissionCount={emissions.length}
        verify={choices.verify}
        newKeys={newKeys}
        onOpen={open}
      />
      {baseline && (
        <BaselineChanges
          baseline={baseline}
          changes={changes}
          complete={state?.phase === 'complete'}
          onClear={() => keep(null)}
        />
      )}
      <DetectedEnergy
        state={state}
        emissions={emissions}
        confirmedEmissions={confirmedEmissions}
        region={region}
        sort={sort}
        onSort={setSort}
        activeOnly={activeOnly}
        onActiveOnly={setActiveOnly}
        showEnergy={showEnergy}
        onShowEnergy={setShowEnergy}
        energyChange={energyChange}
        onOpen={open}
      />
    </>
  );
}

function saveCsv(emissions: Emission[], state: DiscoveryState, region: Region) {
  download(
    new Blob([activityCsv(emissions, state.confirmed, region)], { type: 'text/csv' }),
    `airwolf-activity-${Date.now()}.csv`,
  );
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Everything measured, for the case file.
function save(state: DiscoveryState, region: Region, baseline: Baseline | null) {
  download(
    new Blob([JSON.stringify(activityReport(state, region, baseline), null, 2)], {
      type: 'application/json',
    }),
    `airwolf-activity-${Date.now()}.json`,
  );
}
