import type { ReceiverSettings } from '../../hooks/useReceiverSettings';
import type { connectionFromFrame } from '../../lib/ble-connection';
import { bleFrequency, blePhyLabel } from '../../lib/receiver';
import type { BlePhy } from '../../lib/types';

/**
 * Advertising-channel BLE choices: primary PHY and following. Shown on a
 * BLE advertising channel with the BLE decoder active.
 */
export function BleAdvertisingControls({ rx }: { rx: ReceiverSettings }) {
  const { ble } = rx.receiver;
  // Following retunes the radio, which only the HackRF does.
  const followable = rx.backend === 'hackrf';
  return (
    <>
      <label className="control-label">
        BLE PHY
        <select
          aria-label="BLE PHY"
          value={rx.blePrimaryPhy}
          onChange={(e) => rx.setBlePrimaryPhy(e.target.value as BlePhy)}
        >
          <option value="1m">LE 1M</option>
          <option value="2m">LE 2M</option>
          <option value="coded">LE Coded · S2/S8 auto</option>
        </select>
      </label>
      {followable && ble.phy === '1m' && (
        <label
          className="ble-follow-control"
          title="Experimental following from a fresh CONNECT_IND, including verified interval/window and symmetric PHY updates. USB retuning misses events. Stops on encryption, subrate, unresolvable timing or unsupported asymmetric PHY changes."
        >
          <input
            type="checkbox"
            checked={ble.follow}
            onChange={(e) => {
              rx.setBleFollow(e.target.checked);
              if (e.target.checked) {
                rx.setBleAuxFollow(false);
                rx.setBlePeriodicFollow(false);
                rx.setSampleRate(20);
              }
            }}
          />
          Follow new connection
        </label>
      )}
      {followable && ble.phy !== '2m' && (
        <label
          className="ble-follow-control"
          title="Experimental auxiliary advertising capture. USB retuning can miss short pointer windows; skipped and missed windows are counted."
        >
          <input
            type="checkbox"
            checked={ble.auxFollow}
            onChange={(e) => {
              rx.setBleAuxFollow(e.target.checked);
              if (!e.target.checked) rx.setBlePeriodicFollow(false);
              if (e.target.checked) {
                rx.setBleFollow(false);
                rx.setSampleRate(20);
              }
            }}
          />
          Follow auxiliary advertising
        </label>
      )}
      {followable && ble.phy !== '2m' && (
        <label
          className="ble-follow-control"
          title="Follow one periodic advertising train from observed SyncInfo, including supported auxiliary chains. USB retuning can miss events. PAwR and ACAD updates are not supported."
        >
          <input
            type="checkbox"
            checked={ble.periodicFollow}
            onChange={(e) => {
              rx.setBlePeriodicFollow(e.target.checked);
              if (e.target.checked) {
                rx.setBleAuxFollow(true);
                rx.setBleFollow(false);
                rx.setSampleRate(20);
              }
            }}
          />
          Follow periodic advertising
        </label>
      )}
    </>
  );
}

/**
 * Data-channel BLE choices (receive mode, PHY, connection parameters) and
 * loading the selected frame's connection.
 */
export function BleConnectionControls({
  rx,
  selectedConnection,
  onTune,
  onNotice,
}: {
  rx: ReceiverSettings;
  selectedConnection: ReturnType<typeof connectionFromFrame>;
  onTune(frequency: number): void;
  onNotice(message: string): void;
}) {
  const { blePhy, bleAuxiliary, bleDiscover } = rx;
  const { bleDataChannel, connection, channel } = rx.receiver;
  return (
    <div className="ble-connection">
      {bleDataChannel && (
        <>
          <label className="control-label">
            Receive
            <select
              aria-label="BLE receive mode"
              value={bleDiscover ? 'discover' : bleAuxiliary ? 'advertising' : 'connection'}
              onChange={(e) => {
                rx.setBleAuxiliary(e.target.value === 'advertising');
                rx.setBleDiscover(e.target.value === 'discover');
              }}
            >
              <option value="discover">Advertising + find connections</option>
              <option value="advertising">Advertising only</option>
              <option value="connection">Connection data</option>
            </select>
          </label>
          <label className="control-label">
            BLE PHY
            <select
              aria-label="BLE PHY"
              value={blePhy}
              onChange={(e) => rx.setBlePhy(e.target.value as BlePhy)}
            >
              <option value="1m">LE 1M</option>
              <option value="2m">LE 2M</option>
              <option value="coded">LE Coded · S2/S8 auto</option>
            </select>
          </label>
          {!bleAuxiliary && !bleDiscover && (
            <div className="connection-inputs">
              <label className="control-label">
                Access address
                <input
                  aria-label="BLE access address"
                  placeholder="AA08192B"
                  value={rx.bleAddress}
                  maxLength={10}
                  onChange={(e) => rx.setBleAddress(e.target.value)}
                  spellCheck={false}
                />
              </label>
              <label className="control-label">
                CRC init
                <input
                  aria-label="BLE CRC init"
                  placeholder="C4C181"
                  value={rx.bleInit}
                  maxLength={8}
                  onChange={(e) => rx.setBleInit(e.target.value)}
                  spellCheck={false}
                />
              </label>
            </div>
          )}
          <p className="connection-note">
            {bleDiscover && blePhy === 'coded'
              ? `${blePhyLabel(blePhy)} · advertising packets · finding connections needs LE 1M or LE 2M`
              : bleDiscover
                ? `${blePhyLabel(blePhy)} · advertising packets, and connections found from their traffic: one appears once two of its packets agree on access address and CRC init. Select one and use it below.`
                : bleAuxiliary
                  ? `${blePhyLabel(blePhy)} · advertising access address · fixed channel`
                  : connection
                    ? `${blePhyLabel(blePhy)} · fixed channel · no hopping`
                    : 'Enter connection hex values to decode. Spectrum only until set.'}
          </p>
        </>
      )}
      {selectedConnection && (
        <button
          className="button"
          onClick={() => {
            rx.setBleAddress(selectedConnection.address);
            rx.setBleInit(selectedConnection.crc);
            rx.setBlePhy('discovered' in selectedConnection ? selectedConnection.phy : '1m');
            rx.setBleAuxiliary(false);
            rx.setBleDiscover(false);
            if (!bleDataChannel || !selectedConnection.channels.includes(channel!))
              onTune(bleFrequency(selectedConnection.channels[0])!);
            onNotice(
              'Connection settings loaded. Fixed-channel reception. To follow a new connection, enable following on an advertising channel.',
            );
          }}
        >
          {'discovered' in selectedConnection
            ? 'Use selected connection'
            : 'Use selected CONNECT_IND'}
        </button>
      )}
    </div>
  );
}
