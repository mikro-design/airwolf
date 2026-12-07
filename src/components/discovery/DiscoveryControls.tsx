// Scan controls: bands, sweep time, band plan, decoder confirmation and
// searches, saving and the baseline, and starting or stopping the run.
import {
  Bookmark,
  Download,
  FileSpreadsheet,
  FileText,
  Radar,
  Square,
  StepForward,
} from 'lucide-react';
import type { Region } from '../../lib/bandplan';
import { scanProfiles, type DiscoveryState, type ScanProfile } from '../../lib/discovery';
import type { RadioConfig } from '../../lib/types';
import {
  nrBandSearch,
  nrBandSearchDwell,
  sweepPresets,
  sweepRanges,
  wifi5SearchChannels,
  wifiDwell,
  type SweepPreset,
} from '../../lib/sweep';
import type { DiscoveryChoices } from '../../hooks/useDiscovery';
import ActionMenu from '../ActionMenu';

export default function DiscoveryControls({
  choices,
  backend,
  state,
  running,
  onSave,
  onCsv,
  onDevicesCsv,
  onBaseline,
  onFinish,
  onPcap,
  onTextReport,
  onStop,
  onStart,
}: {
  choices: DiscoveryChoices;
  backend: RadioConfig['backend'];
  state: DiscoveryState | null;
  running: boolean;
  onSave(): void;
  onCsv(): void;
  onDevicesCsv(): void;
  onBaseline(): void;
  onFinish(): void;
  onPcap(): void;
  onTextReport(): void;
  onStop(): void;
  onStart(): void;
}) {
  const { preset, seconds, verify, sensitive, nrSearch, wifi5Search, region, profile } = choices;
  const thorough = profile === 'thorough';
  const pluto = backend === 'pluto',
    analyzer = backend === 'fsw';
  const wifi5Tunings = wifi5SearchChannels(sweepRanges(preset)).length;
  // At most this many band-search tunings (fewer where emissions already
  // planned NR tunings), each a fixed dwell.
  const nrSearchTunings = nrBandSearch(region, sweepRanges(preset), []).length;
  return (
    <>
      <div className="forensics-controls">
        <label>
          Bands{' '}
          <select
            aria-label="Discovery bands"
            value={preset}
            disabled={running}
            onChange={(e) => choices.setPreset(e.target.value as SweepPreset)}
          >
            {sweepPresets.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sweep for{' '}
          <select
            aria-label="Sweep time"
            value={seconds}
            disabled={running}
            onChange={(e) => choices.setSeconds(Number(e.target.value))}
          >
            {[5, 10, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} s
              </option>
            ))}
            <option value={0}>Until stopped (monitor)</option>
          </select>
        </label>
        <label title={scanProfiles.find((p) => p.value === profile)?.title}>
          Profile{' '}
          <select
            aria-label="Scan profile"
            value={profile}
            disabled={running || !verify}
            onChange={(e) => choices.setProfile(e.target.value as ScanProfile)}
          >
            {scanProfiles.map((p) => (
              <option key={p.value} value={p.value} title={p.title}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label title="Allocation table used to name signals no decoder confirms, and the LTE bands in service there (only those are searched)">
          Band plan{' '}
          <select
            aria-label="Band plan"
            value={region}
            onChange={(e) => choices.chooseRegion(e.target.value as Region)}
          >
            <option value="EU">Europe</option>
            <option value="US">United States</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={verify}
            disabled={running}
            onChange={(e) => choices.setVerify(e.target.checked)}
          />{' '}
          Confirm with decoders
        </label>
        {!analyzer && (
          <label
            title={
              pluto
                ? 'Pluto sweep at 55 dB manual gain, then the AD936x AGC for each decoder tuning. Off: the receiver’s own gain settings.'
                : 'HackRF RF amp on, LNA 40/VGA 24 for the sweep; each decoder tuning then gets the gain its emission’s measured level calls for. Off: the receiver’s own LNA/VGA settings.'
            }
          >
            <input
              type="checkbox"
              checked={sensitive}
              disabled={running}
              onChange={(e) => choices.setSensitive(e.target.checked)}
            />{' '}
            {pluto ? 'Sensitive (high gain, AGC)' : 'Sensitive (RF amp, automatic gain)'}
          </label>
        )}
        {wifi5Tunings > 0 && (
          <label title="Tune every 5 GHz Wi-Fi channel after everything else, for access points too weak or too quiet for the sweep to show.">
            <input
              type="checkbox"
              checked={wifi5Search || thorough}
              disabled={running || !verify || thorough}
              onChange={(e) => choices.setWifi5Search(e.target.checked)}
            />{' '}
            Search all 5 GHz Wi-Fi channels (up to {Math.ceil((wifi5Tunings * wifiDwell) / 60)} min
            more)
          </label>
        )}
        {nrSearchTunings > 0 && (
          <label title="Quiet 5G NR cells send little more than their SS/PBCH blocks and add no measurable energy to a sweep. This searches the band plan’s NR FDD bands for them, tuning by tuning, after everything else.">
            <input
              type="checkbox"
              checked={nrSearch || thorough}
              disabled={running || !verify || thorough}
              onChange={(e) => choices.setNrSearch(e.target.checked)}
            />{' '}
            Search 5G bands below the noise (up to{' '}
            {Math.ceil((nrSearchTunings * nrBandSearchDwell) / 60)} min more)
          </label>
        )}
      </div>
      <div className="forensics-actions">
        {running ? (
          <button className="button" onClick={onStop}>
            <Square size={13} /> Stop
          </button>
        ) : (
          <button className="button primary" onClick={onStart}>
            <Radar size={14} /> Find signals
          </button>
        )}
        {running && state?.phase === 'verifying' && state.profile === 'watch' && (
          <button
            className="button"
            title="End watching after this tuning and complete the run"
            onClick={onFinish}
          >
            <StepForward size={13} /> Finish watching
          </button>
        )}
        {running && state?.phase === 'sweeping' && verify && (
          <button
            className="button"
            title="End the sweep and confirm what it found with the decoders"
            onClick={onFinish}
          >
            <StepForward size={13} /> Stop sweep and confirm
          </button>
        )}
        <span className="forensics-actions-gap" />
        <ActionMenu
          label="Save and export"
          icon={<Download size={14} />}
          disabled={!state}
          items={[
            {
              label: 'Save results',
              icon: <Download size={14} />,
              disabled: !state || state.phase === 'verifying',
              title: 'The emissions, candidates and decoder results as JSON',
              onSelect: onSave,
            },
            {
              label: 'Export CSV',
              icon: <FileSpreadsheet size={14} />,
              disabled: !state?.emissions.length,
              title: 'The emissions as a spreadsheet, one row each, in the current order',
              onSelect: onCsv,
            },
            {
              label: 'Devices CSV',
              icon: <FileSpreadsheet size={14} />,
              disabled: !state?.devices?.length,
              title: 'The devices as a spreadsheet, one row each',
              onSelect: onDevicesCsv,
            },
            {
              label: 'Frames PCAP',
              icon: <Download size={14} />,
              disabled: !state?.captured?.kept,
              title: `Every valid frame the decoders heard in this scan, as one PCAPNG for Wireshark${state?.captured?.dropped ? ` (${state.captured.dropped.toLocaleString()} later frames were past the ${state.captured.kept.toLocaleString()}-frame limit)` : ''}`,
              onSelect: onPcap,
            },
            {
              label: 'Text report',
              icon: <FileText size={14} />,
              disabled: !state,
              title:
                'A plain-text report in the manner of nmap: how the scan ran, what it did not cover, then each device',
              onSelect: onTextReport,
            },
          ]}
        />
        <button
          className="button"
          disabled={!state || (state.phase !== 'complete' && state.phase !== 'stopped')}
          title="Keep this run as the reference; later runs report what is new, gone or stronger"
          onClick={onBaseline}
        >
          <Bookmark size={14} /> Use as baseline
        </button>
      </div>
      <p className="forensics-note">
        {analyzer
          ? 'The FSW sweeps the selected bands itself (Spectrum mode, 10 kHz resolution bandwidth, levels relative to its reference level, 1,000 MHz per sweep), then its captures check each signal it finds with the decoders. The Bluetooth advertising channels are always listened to; GPS needs continuous reception, which the FSW does not provide. Only what a decoder confirmed is listed as found.'
          : `${
              pluto
                ? 'The Pluto steps through the selected bands, one tuning at a time (slower than a HackRF hardware sweep),'
                : 'One HackRF hardware sweep maps every selected band at once (about 8 GHz/s),'
            } then the decoders check each signal it finds. The Bluetooth advertising channels and GPS (which lies below the noise, where no sweep can see it) are always listened to. Only what a decoder confirmed is listed as found.`}
      </p>
    </>
  );
}
