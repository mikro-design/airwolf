import { useEffect, useRef, useState } from 'react';
import type { RadioConfig, RadioDeviceInfo } from '../lib/types';
import { UWB_CAPTURE_MS } from '../lib/uwb';
type Settings = NonNullable<RadioConfig['fsw']>;
const captureLengths = [20, 50, 200, 1000];
export interface UwbCapture {
  captureMs: number;
  triggerLevel: number;
}
// UWB (802.15.4 HRP) captures are short and start on the FSW's IF power
// trigger; other protocols capture continuously.
export function FswSettings({
  value,
  initialInfo,
  onChange,
  onDevice,
  uwb,
  onUwbChange,
}: {
  value: Settings;
  initialInfo: RadioDeviceInfo | null;
  onChange: (settings: Settings) => void;
  onDevice: (info: RadioDeviceInfo) => void;
  uwb?: UwbCapture;
  onUwbChange?: (capture: UwbCapture) => void;
}) {
  const [host, setHost] = useState(value.host),
    [info, setInfo] = useState<RadioDeviceInfo | null>(initialInfo),
    [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const current = useRef(value);
  current.current = value;
  useEffect(
    () => () => {
      ++sequence.current;
    },
    [],
  );
  function editHost(next: string) {
    ++sequence.current;
    setBusy(false);
    setHost(next);
    setInfo(null);
    onDevice({ available: false, details: 'Connect to check the FSW at this address.' });
  }
  async function connect() {
    const id = ++sequence.current;
    setBusy(true);
    try {
      const result = await window.radio!.info({ backend: 'fsw', uri: host.trim() });
      if (id !== sequence.current) return;
      setInfo(result);
      onDevice(result);
      if (result.available && result.fsw) onChange({ ...current.current, host: result.fsw.host });
    } catch (e) {
      if (id === sequence.current) {
        const failed = { available: false, details: (e as Error).message };
        setInfo(failed);
        onDevice(failed);
      }
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  return (
    <div className="pluto-settings">
      <label className="control-label">
        FSW address
        <input
          aria-label="FSW address"
          value={host}
          placeholder="IP address or host name"
          maxLength={255}
          spellCheck={false}
          onChange={(e) => editHost(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && host.trim() && !busy) void connect();
          }}
        />
      </label>
      <div className="pluto-actions">
        <button
          type="button"
          className="button subtle"
          disabled={busy || !host.trim()}
          onClick={() => void connect()}
        >
          {busy ? 'Checking…' : 'Connect'}
        </button>
      </div>
      {info && (
        <p className="tuning-note" role="status">
          {info.details}
        </p>
      )}
      <label className="control-label">
        Reference level · dBm
        <input
          aria-label="FSW reference level"
          type="number"
          min="-130"
          max="30"
          step="1"
          value={value.referenceLevel}
          title="0 dBFS on the plot is this level; stronger signals overload the FSW"
          onChange={(e) => {
            const level = Number(e.target.value);
            if (Number.isFinite(level) && level >= -130 && level <= 30)
              onChange({ ...value, referenceLevel: level });
          }}
        />
      </label>
      {uwb && onUwbChange ? (
        <>
          <label className="control-label">
            Trigger level · dBm
            <input
              aria-label="FSW trigger level"
              type="number"
              min="-55"
              max="30"
              step="1"
              value={uwb.triggerLevel}
              title="A capture starts when the IF power rises above this level"
              onChange={(e) => {
                const level = Number(e.target.value);
                if (Number.isFinite(level) && level >= -55 && level <= 30)
                  onUwbChange({ ...uwb, triggerLevel: level });
              }}
            />
          </label>
          <label className="control-label">
            Capture length
            <select
              aria-label="FSW capture length"
              value={uwb.captureMs}
              onChange={(e) => onUwbChange({ ...uwb, captureMs: Number(e.target.value) })}
            >
              {UWB_CAPTURE_MS.map((ms) => (
                <option key={ms} value={ms}>
                  {ms < 1 ? `${ms * 1000} µs` : `${ms} ms`}
                </option>
              ))}
            </select>
          </label>
          <p className="tuning-note">
            UWB captures start when the IF power crosses the trigger level, keeping up to 50 µs
            before it. Each 1 ms at 998.4 MS/s is 8 MB to fetch, so captures are short; a frame
            longer than the capture (0.11 Mb/s) is lost.
          </p>
        </>
      ) : (
        <>
          <label className="control-label">
            Capture length
            <select
              aria-label="FSW capture length"
              value={value.captureMs}
              onChange={(e) => onChange({ ...value, captureMs: Number(e.target.value) })}
            >
              {captureLengths.map((ms) => (
                <option key={ms} value={ms}>
                  {ms < 1000 ? `${ms} ms` : `${ms / 1000} s`}
                </option>
              ))}
            </select>
          </label>
          <p className="tuning-note">
            The FSW captures to its memory, then sends each capture over the network. Each capture
            is continuous; the air time while one is sent is not received. dBFS on the plot is
            relative to the reference level.
          </p>
        </>
      )}
    </div>
  );
}
