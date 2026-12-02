import { useEffect, useRef, useState } from 'react';
import type { RadioConfig, RadioDeviceInfo } from '../lib/types';
type Settings = NonNullable<RadioConfig['iio']>;
// How often USB is checked for a Pluto while none is connected.
export const PLUTO_RESCAN_MS = 3000;
export function PlutoSettings({
  value,
  initialInfo,
  onChange,
  onDevice,
  receiving = false,
}: {
  value: Settings;
  initialInfo: RadioDeviceInfo | null;
  onChange: (settings: Settings) => void;
  onDevice: (info: RadioDeviceInfo) => void;
  /** While receiving, the receiver itself notices an unplugged Pluto. */
  receiving?: boolean;
}) {
  // The Pluto is used over USB. Its USB address changes when it is plugged
  // in again, so the panel finds it each time it opens, on Rescan, and every
  // few seconds while not receiving (unplugged, plugged in, or back at a new
  // address), and connects by itself; with several Plutos plugged in, one is
  // picked here. While receiving, the receiver resumes on a replugged Pluto
  // by itself and reports its new address.
  const [uri, setUri] = useState(value.uri),
    [info, setInfo] = useState<RadioDeviceInfo | null>(initialInfo),
    [found, setFound] = useState<{ uri: string; description: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0),
    working = useRef(false);
  const current = useRef(value);
  current.current = value;
  // The receiver moved to a replugged Pluto's new address.
  useEffect(() => setUri(value.uri), [value.uri]);
  async function connect(next: string, id = ++sequence.current) {
    working.current = true;
    setBusy(true);
    setUri(next);
    try {
      const result = await window.radio!.info({ backend: 'pluto', uri: next });
      if (id !== sequence.current) return;
      setInfo(result);
      onDevice(result);
      if (result.available && result.iio)
        onChange({
          ...current.current,
          uri: result.iio.uri,
          adcBits: result.iio.adcBits,
          serial: result.iio.serial,
          channel: current.current.channel < result.iio.channels ? current.current.channel : 0,
        });
    } catch (e) {
      if (id !== sequence.current) return;
      const failed = { available: false, details: (e as Error).message };
      setInfo(failed);
      onDevice(failed);
    } finally {
      if (id === sequence.current) {
        working.current = false;
        setBusy(false);
      }
    }
  }
  /** Look for Plutos on USB. `quiet`: the background check while none is connected. */
  async function scan(quiet = false) {
    // A background check never interrupts a scan or connect in progress.
    if (quiet && working.current) return;
    const id = ++sequence.current;
    working.current = true;
    if (!quiet) setBusy(true);
    try {
      const result = await window.radio!.info({ backend: 'pluto' });
      if (id !== sequence.current) return;
      const usb = (result.iioDevices ?? []).filter((d) => d.uri.startsWith('usb:'));
      setFound(usb);
      // The one used last (by serial: a replugged Pluto has a new address),
      // or the only one plugged in.
      const serial = current.current.serial;
      const pick =
        (serial
          ? usb.find((d) => d.description.toLowerCase().includes(`serial=${serial}`))
          : usb.find((d) => d.uri === current.current.uri)) ??
        (usb.length === 1 ? usb[0] : undefined);
      // Still there at the same address: nothing to do.
      if (pick && quiet && pick.uri === current.current.uri && info?.available) return;
      if (pick) return void (await connect(pick.uri, id));
      setUri('');
      const missing = {
        available: false,
        details: usb.length
          ? `${usb.length} Plutos on USB: choose one.`
          : 'No Pluto found on USB. Plug it in: it is found automatically.',
      };
      // The background check repeats itself: only a change is shown.
      if (!quiet || info?.details !== missing.details) {
        setInfo(missing);
        onDevice(missing);
      }
    } catch (e) {
      if (id !== sequence.current) return;
      const failed = { available: false, details: (e as Error).message };
      setInfo(failed);
      onDevice(failed);
    } finally {
      if (id === sequence.current) {
        working.current = false;
        setBusy(false);
      }
    }
  }
  const scanRef = useRef(scan);
  scanRef.current = scan;
  useEffect(() => {
    void scan();
    return () => {
      ++sequence.current;
    };
    // Once per opening of the panel.
  }, []);
  // While not receiving, check USB again every few seconds, so a Pluto
  // plugged in, unplugged or back in is seen without pressing anything.
  useEffect(() => {
    if (receiving) return;
    const timer = setInterval(() => void scanRef.current(true), PLUTO_RESCAN_MS);
    return () => clearInterval(timer);
  }, [receiving]);
  return (
    <div className="pluto-settings">
      {found.length > 1 && (
        <label className="control-label">
          Pluto on USB
          <select
            aria-label="Pluto on USB"
            value={uri}
            onChange={(e) => e.target.value && void connect(e.target.value)}
          >
            <option value="">Choose a Pluto</option>
            {found.map((d) => (
              <option key={d.uri} value={d.uri}>
                {d.description} · {d.uri}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="pluto-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={() => void scan()}>
          {busy ? 'Looking for the Pluto…' : 'Rescan USB'}
        </button>
      </div>
      {info && (
        <p className="tuning-note" role="status">
          {info.details}
        </p>
      )}
      <label className="control-label">
        RX input
        <select
          aria-label="Pluto RX input"
          value={value.channel}
          onChange={(e) => onChange({ ...value, channel: Number(e.target.value) })}
        >
          <option value="0">RX1</option>
          {(info?.iio?.channels ?? 1) > 1 && <option value="1">RX2</option>}
        </select>
      </label>
      <label className="control-label">
        Gain control
        <select
          aria-label="Pluto gain control"
          value={value.gainMode}
          onChange={(e) => onChange({ ...value, gainMode: e.target.value as Settings['gainMode'] })}
        >
          <option value="manual">Manual</option>
          <option value="slow_attack">Slow AGC</option>
          <option value="fast_attack">Fast AGC</option>
        </select>
      </label>
      {value.gainMode === 'manual' && (
        <label className="control-label">
          RX gain · dB
          <input
            aria-label="Pluto RX gain"
            type="number"
            min="-10"
            max="80"
            step="1"
            value={value.gain}
            title={info?.iio?.gainRange}
            onChange={(e) => onChange({ ...value, gain: Number(e.target.value) })}
          />
        </label>
      )}
      <label className="control-label">
        RX filter · MHz (0 = auto)
        <input
          aria-label="Pluto RX bandwidth"
          type="number"
          min="0"
          max="20"
          step="0.1"
          value={value.bandwidth / 1e6}
          title={info?.iio?.bandwidthRange}
          onChange={(e) =>
            onChange({ ...value, bandwidth: Math.round(Number(e.target.value) * 1e6) })
          }
        />
      </label>
      <p className="tuning-note">One RX input at a time · fixed-channel BLE.</p>
    </div>
  );
}
