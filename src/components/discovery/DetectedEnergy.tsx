// All detected energy: occupancy strips and heat maps of the swept ranges,
// and the sortable table of emissions with each one's decoder verdict.
import type { Region } from '../../lib/bandplan';
import { activeNow, reportSorts, sortEmissions, type ReportSort } from '../../lib/activity-report';
import type { DiscoveryState } from '../../lib/discovery';
import type { SurveyTarget } from '../../lib/forensics';
import type { Emission } from '../../lib/sweep';
import HeatMap from '../HeatMap';
import OccupancyStrip from './OccupancyStrip';
import { EmissionRow, ListeningRow } from './EmissionRows';

export default function DetectedEnergy({
  state,
  emissions,
  confirmedEmissions,
  region,
  sort,
  onSort,
  activeOnly,
  onActiveOnly,
  showEnergy,
  onShowEnergy,
  energyChange,
  onOpen,
}: {
  state: DiscoveryState | null;
  /** Emissions listed (receiver spurs only when shown). */
  emissions: Emission[];
  confirmedEmissions: number;
  region: Region;
  sort: ReportSort;
  onSort(sort: ReportSort): void;
  activeOnly: boolean;
  onActiveOnly(activeOnly: boolean): void;
  /** Whether the details are open. */
  showEnergy: boolean;
  onShowEnergy(open: boolean): void;
  /** Change since the baseline by emission id ("New", "+6 dB"). */
  energyChange: Map<string, string>;
  onOpen(target: SurveyTarget): void;
}) {
  const listed = sortEmissions(
    activeOnly && state ? emissions.filter((e) => activeNow(e, state.occupancy.time)) : emissions,
    sort,
  );
  const listening = state?.targets.filter((t) => !t.emission) ?? [];
  return (
    <details
      className="energy-details"
      open={showEnergy}
      onToggle={(e) => onShowEnergy(e.currentTarget.open)}
    >
      <summary>
        All detected energy
        {state
          ? ` · ${emissions.length} ${emissions.length === 1 ? 'emission' : 'emissions'}, ${confirmedEmissions} confirmed`
          : ''}
      </summary>
      {state && (
        <div className="forensics-filters">
          <label>
            Sort by{' '}
            <select
              aria-label="Sort activity"
              value={sort}
              onChange={(e) => onSort(e.target.value as ReportSort)}
            >
              {reportSorts.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label title="Seen above the floor in the last 10 s of sweeping">
            <input
              type="checkbox"
              checked={activeOnly}
              onChange={(e) => onActiveOnly(e.target.checked)}
            />{' '}
            Active in the last 10 s only
          </label>
          <span>
            {listed.length} of {emissions.length} shown
          </span>
        </div>
      )}
      {showEnergy && state && state.occupancy.ranges.length > 0 && (
        <div className="discovery-strips">
          {state.occupancy.ranges.map((range) => (
            <div key={range.startHz} className="discovery-range">
              <OccupancyStrip
                range={range}
                emissions={emissions}
                confirmed={state.confirmed}
                frames={state.occupancy.frames}
              />
              <HeatMap range={range} frames={state.occupancy.frames} />
            </div>
          ))}
        </div>
      )}
      <div className="forensics-results">
        <table aria-label="Detected activity">
          <thead>
            <tr>
              <th>MHz</th>
              <th>Width</th>
              <th>Peak</th>
              <th>Above floor</th>
              <th>On air</th>
              <th>First seen</th>
              <th>Last seen</th>
              <th>Identified as</th>
              <th>Confirmed</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {listed.map((e) => (
              <EmissionRow
                key={e.id}
                emission={e}
                state={state!}
                region={region}
                change={energyChange.get(e.id)}
                onOpen={onOpen}
              />
            ))}
            {listening.map((t) => (
              <ListeningRow key={t.id} target={t} state={state!} onOpen={onOpen} />
            ))}
          </tbody>
        </table>
        {!listed.length && !listening.length && (
          <div className="forensics-empty">
            {emissions.length
              ? 'Nothing was active in the last 10 s.'
              : state?.phase === 'complete'
                ? 'Nothing stood above the noise floor in these bands. Raise LNA/VGA gain or sweep longer.'
                : 'Emissions will appear here as the sweep finds them.'}
          </div>
        )}
      </div>
    </details>
  );
}
