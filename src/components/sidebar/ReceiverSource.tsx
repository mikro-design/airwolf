import { useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { FswSettings } from '../FswSettings';
import { PlutoSettings } from '../PlutoSettings';
import type { ReceiverSettings } from '../../hooks/useReceiverSettings';
import type { Backend, SourceMode } from '../../lib/receiver-config';
import { PLUTO_RESCAN_MS } from '../PlutoSettings';

/** The receiver hardware: device status, input source and the selected radio's settings. */
export default function ReceiverSource({
  rx,
  mode,
  onSource,
  receiving = false,
}: {
  rx: ReceiverSettings;
  mode: SourceMode;
  onSource(mode: SourceMode, backend: Backend): void;
  /** The radio is in use (reception or a survey): no background USB checks. */
  receiving?: boolean;
}) {
  const { backend, device, deviceSerial, fswSettings, profile } = rx;
  // While idle, list HackRF boards again every few seconds, so one plugged in
  // or unplugged shows without pressing Refresh.
  const checkHackrf = mode === 'live' && backend === 'hackrf' && !receiving;
  const checkRef = useRef(rx.checkHackrfDevices);
  checkRef.current = rx.checkHackrfDevices;
  useEffect(() => {
    if (!checkHackrf) return;
    const timer = setInterval(() => checkRef.current(), PLUTO_RESCAN_MS);
    return () => clearInterval(timer);
  }, [checkHackrf]);
  return (
    <>
      <div className="sidebar-section-title">
        <span
          title={
            device?.details ??
            (backend === 'pluto' ? 'Pluto+' : backend === 'fsw' ? 'R&S FSW' : 'HackRF One')
          }
        >
          <i className={`dot ${device?.available ? 'green' : ''}`} />{' '}
          {backend === 'pluto' ? 'PLUTO+' : backend === 'fsw' ? 'R&S FSW' : 'HACKRF ONE'}
        </span>
        <button
          className="icon-button"
          aria-label="Refresh device"
          title="Refresh device"
          onClick={rx.refreshDevice}
        >
          <RefreshCw size={12} />
        </button>
      </div>
      <label className="control-label">
        Input source
        <select
          value={mode === 'live' && backend !== 'hackrf' ? backend : mode}
          onChange={(e) => {
            const value = e.target.value;
            onSource(
              value === 'pluto' || value === 'fsw' ? 'live' : (value as SourceMode),
              value === 'pluto' || value === 'fsw' ? value : value === 'live' ? 'hackrf' : backend,
            );
          }}
        >
          <option value="demo">Demo · synthetic packets</option>
          <option value="live">HackRF One · USB</option>
          <option value="pluto">Pluto+ · USB</option>
          <option value="fsw">R&amp;S FSW · LAN</option>
          <option value="import">Imported packets</option>
        </select>
      </label>
      {mode === 'live' && backend === 'fsw' && (
        <FswSettings
          initialInfo={device}
          value={fswSettings}
          onChange={rx.setFswSettings}
          onDevice={rx.setDevice}
          {...(profile.id === 'uwb' ? { uwb: rx.uwbCapture, onUwbChange: rx.setUwbCapture } : {})}
        />
      )}
      {mode === 'live' && backend === 'pluto' && (
        <PlutoSettings
          initialInfo={device}
          value={rx.iioSettings}
          onChange={rx.setIioSettings}
          onDevice={rx.setDevice}
          receiving={receiving}
        />
      )}
      {mode === 'live' && backend === 'hackrf' && (!!device?.serials?.length || deviceSerial) && (
        <label className="control-label">
          Device{' '}
          {device?.serials?.length ? `· ${device.serials.length} connected` : '· disconnected'}
          <select
            aria-label="HackRF device"
            value={deviceSerial}
            title={deviceSerial || 'Select a HackRF by serial number'}
            onChange={(e) => rx.setDeviceSerial(e.target.value)}
          >
            <option value="" disabled>
              Select a HackRF
            </option>
            {deviceSerial && !device?.serials?.includes(deviceSerial) && (
              <option value={deviceSerial}>Disconnected · …{deviceSerial.slice(-12)}</option>
            )}
            {device?.serials?.map((serial, index) => (
              <option
                key={`${serial}-${index}`}
                value={serial}
                title={serial}
                disabled={device.serials!.filter((s) => s === serial).length > 1}
              >
                HackRF {index + 1} · …{serial.slice(-12)}
              </option>
            ))}
          </select>
        </label>
      )}
      {mode === 'live' && backend === 'hackrf' && rx.needsDeviceSelection && (
        <p className="tuning-note">
          {device?.serials?.some((serial, index) => device.serials!.indexOf(serial) !== index)
            ? 'Duplicate serials: disconnect one board.'
            : 'Select a HackRF to start.'}
        </p>
      )}
    </>
  );
}
