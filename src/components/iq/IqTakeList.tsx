// The take library: every recording; a click selects one.
import type { IqState } from '../../lib/types';

export default function IqTakeList({
  captures,
  selectedId,
  onSelect,
}: {
  captures: IqState['captures'];
  selectedId: string | undefined;
  onSelect(id: string): void;
}) {
  return (
    <nav className="iq-takes" aria-label="IQ takes">
      <strong>
        RECORDINGS <span>{captures.length}</span>
      </strong>
      {captures.map((t) => (
        <button
          key={t.id}
          className={selectedId === t.id ? 'selected' : ''}
          onClick={() => onSelect(t.id)}
        >
          <b>{t.name}</b>
          <small>
            {(t.samples / t.sampleRateHz).toFixed(3)} s · {(t.centerFrequencyHz / 1e6).toFixed(3)}{' '}
            MHz{t.imported ? ' · imported' : ''}
          </small>
        </button>
      ))}
    </nav>
  );
}
