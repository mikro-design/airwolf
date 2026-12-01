// What the decoders confirmed, by protocol, with what is new since the
// baseline and what was listened for but not heard.
import { ArrowUpRight } from 'lucide-react';
import { rowSignals } from '../../lib/baseline';
import type { DiscoveryState } from '../../lib/discovery';
import { findings } from '../../lib/findings';
import type { SurveyTarget } from '../../lib/forensics';

function NewBadge({ count }: { count: number }) {
  return count ? <span className="finding-new">{count === 1 ? 'new' : `${count} new`}</span> : null;
}

export default function DiscoveryFindings({
  state,
  emissionCount,
  verify,
  newKeys,
  onOpen,
}: {
  state: DiscoveryState | null;
  /** Emissions listed so far. */
  emissionCount: number;
  verify: boolean;
  /** Signals not in the baseline. */
  newKeys: Set<string>;
  onOpen(target: SurveyTarget): void;
}) {
  const found = state ? findings(state) : { groups: [], absent: [] };
  return (
    <section className="findings" aria-label="Signals found">
      {found.groups.map((group) => (
        <div key={group.protocol} className="finding-group">
          <h3>
            {group.label} <span className="muted">· {group.summary}</span>
          </h3>
          <ul>
            {group.items.map((item) => (
              <li key={item.key}>
                <span className="finding-title">
                  {item.title}
                  <NewBadge
                    count={
                      Object.keys(rowSignals(item.target)).filter((k) => newKeys.has(k)).length
                    }
                  />
                </span>
                <span className="finding-detail">{item.detail}</span>
                <button
                  className="text-button"
                  aria-label={`Open ${group.label} ${item.title} in Live analysis`}
                  onClick={() => onOpen(item.target)}
                >
                  <ArrowUpRight size={14} /> Open
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!found.groups.length && (
        <p className="findings-empty">
          {!state
            ? 'Choose bands, then Find signals. What the decoders confirm is listed here by protocol.'
            : state.phase === 'sweeping'
              ? `Looking for energy… ${emissionCount} ${emissionCount === 1 ? 'place' : 'places'} so far. The decoders check them when the sweep ends.`
              : state.phase === 'verifying'
                ? 'Checking what the sweep found; confirmed signals appear here as soon as a decoder hears them.'
                : !verify
                  ? 'Decoder confirmation is off: the energy found is under All detected energy.'
                  : 'No decoder confirmed a signal. What the sweep found is under All detected energy.'}
        </p>
      )}
      {found.absent.length > 0 && (
        <p className="findings-absent">
          Not heard:{' '}
          {found.absent
            .map((a) =>
              a.protocol === 'gps'
                ? 'GPS (no satellite in 30 s; GPS needs a clear view of the sky)'
                : `${a.label} (${a.tunings} ${a.tunings === 1 ? 'tuning' : 'tunings'} checked)`,
            )
            .join(' · ')}
        </p>
      )}
    </section>
  );
}
