// Rows of the Detected activity table: each emission the sweep found with
// what the decoders made of it, and the channels always listened to.
import { ArrowUpRight } from 'lucide-react';
import { likelyUses, type Region } from '../../lib/bandplan';
import { mhz, seenAgo, widthText } from '../../lib/activity-report';
import type { DiscoveryState } from '../../lib/discovery';
import { surveyTarget } from '../../lib/findings';
import type { SurveyResult, SurveyTarget } from '../../lib/forensics';
import type { DiscoveryTarget, Emission } from '../../lib/sweep';

function verdict(results: SurveyResult[], confirmed: boolean) {
  const valid = results.reduce((n, r) => n + r.valid, 0);
  if (confirmed)
    return {
      text: `✓ ${valid.toLocaleString()} valid frame${valid === 1 ? '' : 's'}`,
      className: 'survey-valid',
    };
  if (results.some((r) => r.state === 'receiving')) return { text: 'Listening…', className: '' };
  if (results.some((r) => r.state === 'error'))
    return { text: results.find((r) => r.error)?.error ?? 'Failed', className: 'survey-invalid' };
  const invalid = results.reduce((n, r) => n + r.invalid, 0);
  if (results.length)
    return { text: invalid ? `${invalid} damaged, none valid` : 'No frames', className: 'muted' };
  return null;
}

export function EmissionRow({
  emission: e,
  state,
  region,
  change,
  onOpen,
}: {
  emission: Emission;
  state: DiscoveryState;
  region: Region;
  change?: string;
  onOpen(t: SurveyTarget): void;
}) {
  const uses = likelyUses(e.centerHz, region);
  const targets = state.targets.filter((t) => t.emission === e.id);
  const groups = [...new Set(e.candidates.map((c) => c.group))];
  const confirmedGroup = groups.find((g) => state.confirmed.has(g));
  const shown = confirmedGroup
    ? e.candidates.filter((c) => c.group === confirmedGroup)
    : e.candidates;
  const results = targets.map((t) => state.results.get(t.id)).filter((r): r is SurveyResult => !!r);
  const confirmedResults = confirmedGroup ? results.filter((r) => r.valid > 0) : results;
  const status = state.phase === 'sweeping' ? null : verdict(confirmedResults, !!confirmedGroup);
  const best = targets.find((t) => (state.results.get(t.id)?.valid ?? 0) > 0) ?? targets[0];
  return (
    <tr className={results.some((r) => r.state === 'receiving') ? 'receiving' : ''}>
      <td>{mhz(e.centerHz)}</td>
      <td>{widthText(e.bandwidthHz)}</td>
      <td>{e.peak.toFixed(1)}</td>
      <td>+{e.excess.toFixed(0)} dB</td>
      <td>{Math.round(100 * e.activity)}%</td>
      <td>{seenAgo(e.firstSeen, state.occupancy.time)}</td>
      <td className={state.occupancy.time - e.lastSeen < 1000 ? 'survey-valid' : undefined}>
        {seenAgo(e.lastSeen, state.occupancy.time)}
      </td>
      <td
        title={
          [
            ...shown.map((c) => c.note),
            uses.length ? `Band plan: ${uses.map((u) => u.label).join(' · ')}` : '',
          ]
            .filter(Boolean)
            .join(' · ') || undefined
        }
      >
        {change && <span className="finding-new">{change}</span>}
        {e.spur ? (
          <span className="muted">Likely receiver spur</span>
        ) : confirmedGroup ? (
          (shown.find((c) => results.some((r) => r.valid > 0 && r.config.frequency === c.frequency))
            ?.label ?? shown[0].label)
        ) : shown.length ? (
          shown.map((c) => c.label).join(' · ')
        ) : uses.length ? (
          <span>
            <span className="muted">Likely </span>
            {uses.map((u) => u.label).join(' · ')}
          </span>
        ) : (
          <span className="muted">Unidentified {widthText(e.bandwidthHz)} signal</span>
        )}
      </td>
      <td className={status?.className}>{status?.text ?? '—'}</td>
      <td>
        {best && (
          <button
            className="text-button"
            aria-label={`Open ${mhz(e.centerHz)} MHz in Live analysis`}
            onClick={() => onOpen(surveyTarget(best))}
          >
            <ArrowUpRight size={14} /> Open
          </button>
        )}
      </td>
    </tr>
  );
}

export function ListeningRow({
  target,
  state,
  onOpen,
}: {
  target: DiscoveryTarget;
  state: DiscoveryState;
  onOpen(t: SurveyTarget): void;
}) {
  const result = state.results.get(target.id);
  const status = verdict(result ? [result] : [], state.confirmed.has(target.group));
  return (
    <tr className={result?.state === 'receiving' ? 'receiving' : ''}>
      <td>{target.config.frequency.toFixed(3)}</td>
      <td>—</td>
      <td>—</td>
      <td>—</td>
      <td>—</td>
      <td>—</td>
      <td>—</td>
      <td title="Always checked: advertisements are often too brief for the sweep">
        {target.candidate.label}
      </td>
      <td className={status?.className}>{status?.text ?? '—'}</td>
      <td>
        <button
          className="text-button"
          aria-label={`Open ${target.candidate.label} in Live analysis`}
          onClick={() => onOpen(surveyTarget(target))}
        >
          <ArrowUpRight size={14} /> Open
        </button>
      </td>
    </tr>
  );
}
