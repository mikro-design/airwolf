// What changed since the stored baseline run: new and gone signals, new,
// stronger and gone energy.
import { X } from 'lucide-react';
import { describeEnergy, type Baseline, type Changes } from '../../lib/baseline';

const listed = (items: string[], max = 8) =>
  items.length > max
    ? `${items.slice(0, max).join(' · ')} · +${items.length - max} more`
    : items.join(' · ');

export default function BaselineChanges({
  baseline,
  changes,
  complete,
  onClear,
}: {
  baseline: Baseline;
  changes: Changes | null;
  complete: boolean;
  onClear(): void;
}) {
  const when = new Date(baseline.recordedAt).toLocaleString();
  const rows: [string, string[], string][] = changes
    ? [
        ['New signals', changes.newSignals.map((s) => s.label), 'changes-new'],
        ['Gone', changes.goneSignals.map((s) => s.label), 'changes-gone'],
        ['New devices', changes.newDevices.map((d) => d.label), 'changes-new'],
        [
          'Changed devices',
          changes.changedDevices.map(
            (d) =>
              `${d.label}: ${d.changes.map((c) => `${c.trait} ${c.was} → ${c.now}`).join(', ')}`,
          ),
          'changes-new',
        ],
        ['Devices gone', changes.goneDevices.map((d) => d.label), 'changes-gone'],
        [
          'New energy',
          [...changes.newEnergy].sort((a, b) => b.peak - a.peak).map(describeEnergy),
          'changes-new',
        ],
        [
          'Stronger',
          changes.stronger.map(
            (s) =>
              `${describeEnergy({ ...s.emission, peak: s.emission.typical })} (+${s.byDb.toFixed(0)} dB)`,
          ),
          'changes-new',
        ],
        [
          'Energy gone',
          [...changes.goneEnergy].sort((a, b) => b.peak - a.peak).map(describeEnergy),
          'changes-gone',
        ],
      ]
    : [];
  const any = rows.some(([, items]) => items.length);
  return (
    <section className="changes" aria-label="Changes since baseline">
      <h3>
        Since the baseline of {when}
        <button className="text-button" onClick={onClear} aria-label="Clear baseline">
          <X size={13} /> Clear
        </button>
      </h3>
      {!changes ? (
        <p className="muted">Find signals again to compare with it.</p>
      ) : (
        <>
          {rows
            .filter(([, items]) => items.length)
            .map(([label, items, className]) => (
              <p key={label} className={className}>
                <strong>{label}:</strong> {listed(items)}
              </p>
            ))}
          {!any && (
            <p className="muted">
              {complete ? 'No change in what was compared.' : 'Nothing new so far.'}
            </p>
          )}
          {changes.gainDiffers && (
            <p className="muted">
              Levels are not compared: the baseline was measured with {baseline.gain}.
            </p>
          )}
          {!changes.devicesCompared && (
            <p className="muted">
              Devices are not compared: the baseline was kept before Airwolf listed devices.
            </p>
          )}
          {!complete && <p className="muted">What is gone is reported once a run completes.</p>}
        </>
      )}
    </section>
  );
}
