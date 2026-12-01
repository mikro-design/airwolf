// Live readouts of the spectrum markers, under the plot.
import type { MarkerReadout } from '../../lib/spectrum-markers';
import { formatDb, formatDelta } from '../../lib/spectrum-view';

export default function SpectrumMarkerTable({
  readouts,
  activeMarker,
  display: { hold, minHold, averageOn },
  onSelect,
  onClear,
  onRemove,
}: {
  readouts: MarkerReadout[];
  activeMarker: number;
  display: { hold: boolean; minHold: boolean; averageOn: boolean };
  onSelect: (id: number) => void;
  onClear: () => void;
  onRemove: (id: number) => void;
}) {
  return (
    <table className="spectrum-marker-table" aria-label="Spectrum markers">
      <thead>
        <tr>
          <th>Marker</th>
          <th>MHz</th>
          <th>dBFS</th>
          {hold && <th>Max hold</th>}
          {minHold && <th>Min hold</th>}
          {averageOn && <th>Average</th>}
          <th>Δ to M1</th>
          <th>
            <button
              className="icon-button"
              aria-label="Clear markers"
              title="Clear markers"
              onClick={onClear}
            >
              ×
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        {readouts.map((r) => (
          <tr
            key={r.id}
            className={r.id === activeMarker ? 'active' : ''}
            onClick={() => onSelect(r.id)}
            aria-selected={r.id === activeMarker}
          >
            <td>M{r.id}</td>
            <td>{r.frequency.toFixed(4)}</td>
            <td>{r.level === null ? 'off band' : formatDb(r.level)}</td>
            {hold && <td>{formatDb(r.held)}</td>}
            {minHold && <td>{formatDb(r.min)}</td>}
            {averageOn && <td>{formatDb(r.average)}</td>}
            <td>
              {r.deltaKHz === null
                ? '—'
                : `${formatDelta(r.deltaKHz, 1)} kHz · ${formatDelta(r.deltaDb, 1)} dB`}
            </td>
            <td>
              <button
                className="icon-button"
                aria-label={`Remove M${r.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(r.id);
                }}
              >
                ×
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
