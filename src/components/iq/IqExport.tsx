// Trimming and export of the selection: IN/OUT samples, the context added
// around a selected frame, and saving the selected samples as SigMF.
import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import type { IqTake } from '../../lib/types';
import { clampSample } from '../../lib/iq-selection';
import type { IqSelection } from '../../hooks/useIqSelection';

/** A sample number field that commits on Enter or blur and reverts on Escape. */
function SampleInput({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit(value: number): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(value);
  const commit = () => {
    const number = text.trim() ? Number(text) : NaN;
    const next = Number.isFinite(number) ? clampSample(number, min, max) : value;
    setDraft(null);
    onCommit(next);
  };
  return (
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      value={text}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

export default function IqExport({
  take,
  sel: { selection, explicit, padding, setPadding, edge },
  focus,
  pending,
  onSave,
}: {
  take: IqTake;
  sel: IqSelection;
  focus: { id: string; packet: number } | null | undefined;
  pending: boolean;
  onSave(description: string): void;
}) {
  const [description, setDescription] = useState('');
  // A new take (or a new frame to show) starts without a description.
  useEffect(() => setDescription(''), [take.id, take.samples, focus]);
  return (
    <>
      <div className="iq-selection-controls">
        <label>
          IN{' '}
          <SampleInput
            label="Start sample"
            min={0}
            max={selection[1] - 1}
            value={selection[0]}
            onCommit={(n) => edge(0, n)}
          />
        </label>
        <label>
          OUT{' '}
          <SampleInput
            label="End sample"
            min={selection[0] + 1}
            max={take.samples}
            value={selection[1]}
            onCommit={(n) => edge(1, n)}
          />
        </label>
        <label>
          Context{' '}
          <input
            aria-label="Packet padding"
            type="number"
            min="0"
            max="1000000"
            value={padding}
            onChange={(e) => setPadding(clampSample(Number(e.target.value), 0, 1000000))}
          />{' '}
          µs
        </label>
        <span>
          {(take.samples / take.sampleRateHz).toFixed(3)} s · {take.sampleRateHz / 1e6} MS/s ·
          {take.datatype ?? 'ci8'}
          {take.adcBits ? ` · ${take.adcBits}-bit samples` : ''}
        </span>
      </div>
      <div className="iq-save">
        <input
          aria-label="Sample description"
          placeholder="Sample name / expected packet / conditions…"
          value={description}
          maxLength={4096}
          onChange={(e) => setDescription(e.target.value)}
        />
        <button
          className="button primary"
          disabled={pending || !explicit}
          onClick={() => onSave(description)}
        >
          <Save size={13} /> Save selection
        </button>
      </div>
    </>
  );
}
