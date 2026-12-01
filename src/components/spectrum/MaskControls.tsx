// The Mask trigger row: shape, level or margin, pre/post-trigger time and
// arming. A flat mask covers the displayed span; a learned one follows the
// Max hold trace. Stays mounted while closed so the form keeps its values.
import { useState } from 'react';
import { MAX_MARGIN_MS, flatMask, learnedMask, type MaskConfig } from '../../lib/mask';

export interface MaskProps {
  config: MaskConfig | null;
  /** Why it cannot be armed now, if it cannot. */
  unavailable?: string;
  takes: number;
  error?: string;
  onChange: (mask: MaskConfig | null) => void;
}

export default function MaskControls({
  open,
  mask,
  low,
  high,
  heldTrace,
  hardwareFrequency,
  sampleRate,
}: {
  open: boolean;
  mask: MaskProps | undefined;
  /** The displayed span (MHz). */
  low: number;
  high: number;
  /** The Max hold trace now, or [] when Max hold is off. */
  heldTrace: () => number[];
  hardwareFrequency: number;
  sampleRate: number;
}) {
  const [maskShape, setMaskShape] = useState<'flat' | 'learn'>('flat'),
    [maskLevelDb, setMaskLevelDb] = useState(-40),
    [maskMarginDb, setMaskMarginDb] = useState(10),
    [maskPre, setMaskPre] = useState(20),
    [maskPost, setMaskPost] = useState(80),
    [maskProblem, setMaskProblem] = useState<string | null>(null);
  if (!mask || !open) return null;
  return (
    <div className="spectrum-controls mask-controls" role="group" aria-label="Mask trigger">
      <span className="control-label">Mask trigger</span>
      <label title="Flat: one level across the displayed span. Learn: the Max hold trace plus a margin, across the sampled band.">
        Shape{' '}
        <select
          aria-label="Mask shape"
          value={maskShape}
          disabled={!!mask.config}
          onChange={(e) => setMaskShape(e.target.value as 'flat' | 'learn')}
        >
          <option value="flat">Flat · displayed span</option>
          <option value="learn">Learn from Max hold</option>
        </select>
      </label>
      {maskShape === 'flat' ? (
        <label>
          Level{' '}
          <input
            type="number"
            aria-label="Mask level dBFS"
            value={maskLevelDb}
            min={-200}
            max={50}
            step={1}
            disabled={!!mask.config}
            onChange={(e) => setMaskLevelDb(Number(e.target.value))}
          />{' '}
          dBFS
        </label>
      ) : (
        <label>
          Margin{' '}
          <input
            type="number"
            aria-label="Mask margin dB"
            value={maskMarginDb}
            min={0}
            max={60}
            step={1}
            disabled={!!mask.config}
            onChange={(e) => setMaskMarginDb(Number(e.target.value))}
          />{' '}
          dB
        </label>
      )}
      <label title="IQ kept before the window that crossed the mask.">
        Before{' '}
        <input
          type="number"
          aria-label="Mask pre-trigger ms"
          value={maskPre}
          min={0}
          max={MAX_MARGIN_MS}
          disabled={!!mask.config}
          onChange={(e) => setMaskPre(Number(e.target.value))}
        />{' '}
        ms
      </label>
      <label title="IQ kept after the window that crossed the mask. The trigger re-arms after it.">
        After{' '}
        <input
          type="number"
          aria-label="Mask post-trigger ms"
          value={maskPost}
          min={0}
          max={MAX_MARGIN_MS}
          disabled={!!mask.config}
          onChange={(e) => setMaskPost(Number(e.target.value))}
        />{' '}
        ms
      </label>
      <button
        className={`text-button ${mask.config ? 'active' : ''}`}
        aria-pressed={!!mask.config}
        disabled={!mask.config && !!mask.unavailable}
        title={mask.unavailable}
        onClick={() => {
          setMaskProblem(null);
          if (mask.config) return mask.onChange(null);
          try {
            for (const ms of [maskPre, maskPost])
              if (!(ms >= 0 && ms <= MAX_MARGIN_MS))
                throw new Error(`Before and after are 0 to ${MAX_MARGIN_MS} ms`);
            const points =
              maskShape === 'flat'
                ? flatMask(low, high, maskLevelDb)
                : learnedMask(heldTrace(), hardwareFrequency, sampleRate, maskMarginDb);
            mask.onChange({ points, preMs: maskPre, postMs: maskPost });
          } catch (e) {
            setMaskProblem((e as Error).message);
          }
        }}
      >
        {mask.config ? 'Disarm mask' : 'Arm mask'}
      </button>
      {(maskProblem ?? (mask.config ? mask.error : mask.unavailable)) && (
        <span className="mask-note" role="alert">
          {maskProblem ?? (mask.config ? mask.error : mask.unavailable)}
        </span>
      )}
    </div>
  );
}
