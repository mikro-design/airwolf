// Where the run is: sweeping, checking tunings or finished, the receiver spur
// toggle and the front-end gain used.
import type { DiscoveryState } from '../../lib/discovery';
import type { Emission } from '../../lib/sweep';
import { elapsedText } from '../../lib/activity-report';

export default function DiscoveryProgress({
  state,
  emissions,
  confirmedEmissions,
  spurs,
  showSpurs,
  onShowSpurs,
}: {
  state: DiscoveryState | null;
  /** Emissions listed (receiver spurs only when shown). */
  emissions: Emission[];
  confirmedEmissions: number;
  /** Likely receiver spurs found. */
  spurs: number;
  showSpurs: boolean;
  onShowSpurs(show: boolean): void;
}) {
  const span = (state?.ranges ?? []).reduce((n, [low, high]) => n + high - low, 0);
  const current = state && [...state.results.values()].find((r) => r.state === 'receiving');
  const checked = state
    ? [...state.results.values()].filter((r) => r.state !== 'receiving').length
    : 0;
  const gain = state
    ? state.occupancy.referenceLevelDbm !== undefined
      ? `Reference level ${state.occupancy.referenceLevelDbm} dBm · RBW ${(state.occupancy.rbwHz ?? 0) / 1000} kHz`
      : state.occupancy.gainDb !== undefined
        ? `Gain ${state.occupancy.gainDb} dB`
        : `LNA ${state.occupancy.lna} dB · VGA ${state.occupancy.vga} dB`
    : '';
  return (
    <div className="forensics-progress" role="status">
      <span>
        {!state
          ? 'Choose bands, then Find signals.'
          : state.phase === 'sweeping'
            ? state.seconds
              ? `Sweeping ${span.toLocaleString()} MHz · ${state.swept.toFixed(0)} of ${state.seconds} s · ${state.occupancy.passes.toLocaleString()} passes`
              : `Monitoring ${span.toLocaleString()} MHz · ${elapsedText(state.swept)} · ${state.occupancy.passes.toLocaleString()} passes · ${emissions.filter((e) => state.occupancy.time - e.lastSeen < 1000).length} active now`
            : state.phase === 'verifying' && state.pass && state.pass > 1
              ? `Watching · pass ${state.pass} · ${state.devices.length} ${state.devices.length === 1 ? 'device' : 'devices'} · ${current ? `${current.label} · ${current.config.frequency.toFixed(3)} MHz` : 'starting decoder'}`
              : state.phase === 'verifying'
                ? `Checking ${Math.min(checked + 1, state.targets.length)} of ${state.targets.length} · ${current ? `${current.label} · ${current.config.frequency.toFixed(3)} MHz` : 'starting decoder'}`
                : `${state.phase === 'complete' ? 'Complete' : state.phase === 'stopped' ? 'Stopped' : 'Failed'} · ${emissions.length} ${emissions.length === 1 ? 'emission' : 'emissions'} · ${confirmedEmissions} confirmed`}
      </span>
      {spurs > 0 && (
        <label title="Constant narrow tones at whole megahertz: the HackRF's own clock harmonics">
          <input
            type="checkbox"
            checked={showSpurs}
            onChange={(e) => onShowSpurs(e.target.checked)}
          />{' '}
          Show {spurs} likely receiver {spurs === 1 ? 'spur' : 'spurs'}
        </label>
      )}
      <span>{gain}</span>
    </div>
  );
}
