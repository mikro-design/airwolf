// Recording controls: record or stop a take, its duration, the data it will
// use and progress while recording.
import { useEffect, useState } from 'react';
import { Circle, Square } from 'lucide-react';
import type { IqState, RadioConfig } from '../../lib/types';
import { clampSample } from '../../lib/iq-selection';

export default function IqRecorder({
  active,
  pending,
  config,
  hopping,
  onRecord,
}: {
  active: IqState['active'];
  pending: boolean;
  config: RadioConfig;
  /** BLE following changes channels, so a fixed-frequency take is not possible. */
  hopping: boolean;
  /** Start a take of `seconds`, or stop the active one (`null`). */
  onRecord(seconds: number | null): void;
}) {
  const [duration, setDuration] = useState(2),
    [elapsed, setElapsed] = useState(0);
  const busy = pending || !!active;
  const maxSeconds = Math.floor((134217728 / (config.sampleRate * 1e6)) * 10) / 10;
  const seconds = Math.min(duration, maxSeconds);
  useEffect(() => {
    if (!active) return;
    const tick = () => setElapsed(Math.min(active.seconds, (Date.now() - active.started) / 1000));
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [active]);
  return (
    <>
      <div className="iq-transport">
        <button
          className={`button ${active ? '' : 'primary'}`}
          disabled={pending || !window.iq || (!active && hopping)}
          title={
            hopping
              ? 'Turn off BLE following for a fixed-frequency take, or select a received frame and choose View IQ.'
              : undefined
          }
          onClick={() => onRecord(active ? null : seconds)}
        >
          {active ? <Square size={13} /> : <Circle size={13} />}{' '}
          {active ? 'Stop take' : 'Record IQ'}
        </button>
        <label>
          Duration{' '}
          <input
            aria-label="IQ duration"
            type="number"
            min="0.05"
            max={maxSeconds}
            step="0.05"
            disabled={busy}
            value={seconds}
            onChange={(e) =>
              setDuration(clampSample(Number(e.target.value) * 100, 5, maxSeconds * 100) / 100)
            }
          />{' '}
          s
        </label>
        <span>
          {config.sampleRate} MS/s ·{' '}
          {(
            seconds *
            config.sampleRate *
            (config.backend === 'pluto' || config.backend === 'fsw' ? 4 : 2)
          ).toFixed(1)}{' '}
          MB · {config.frequency.toFixed(3)} MHz
        </span>
        {active && (
          <span role="status" className="iq-recording">
            ● {active.saving ? 'Saving take…' : `${elapsed.toFixed(1)} / ${active.seconds} s`}
          </span>
        )}
      </div>
      {hopping && !active && (
        <p className="muted">
          Following changes channels. Select a received frame and choose View IQ, or turn off
          following to record a fixed-frequency take.
        </p>
      )}
    </>
  );
}
