import CustomSettings from '../CustomSettings';
import EsbSettings from '../EsbSettings';
import LoRaWanKeys from '../LoRaWanKeys';
import LoraSettings from '../LoraSettings';
import LteControls from '../LteControls';
import ProtocolPanel from '../ProtocolPanel';
import ZigbeeKeys from '../ZigbeeKeys';
import { BleAdvertisingControls, BleConnectionControls } from './BleControls';
import type { ReceiverSettings } from '../../hooks/useReceiverSettings';
import { addressExample } from '../../lib/address-filter';
import { connectionFromFrame } from '../../lib/ble-connection';
import type { Frame } from '../../lib/types';
import { useSpectrum, type SpectrumStore } from '../../lib/spectrum-store';
import { lteBands, lteFrequency } from '../../lib/wideband';

/** The selected protocol's own settings, notes and device-address filter. */
export default function ProtocolSettings({
  rx,
  iqBusy,
  spectrum,
  selectedFrame,
  addressFilter,
  onAddressFilter,
  onKeysChanged,
  onTune,
  onNotice,
}: {
  rx: ReceiverSettings;
  iqBusy: boolean;
  spectrum: SpectrumStore;
  selectedFrame: Frame | undefined;
  addressFilter: string;
  onAddressFilter(value: string): void;
  onKeysChanged(): void;
  onTune(frequency: number): void;
  onNotice(message: string): void;
}) {
  // The LTE receiver reports when the sample rate is too low for system information.
  const lteRequiredRate = useSpectrum(spectrum, (d) =>
    d?.decoder === 'lte' && d.lteBandwidthLimited ? d.lteRequiredSampleRateHz! / 1e6 : undefined,
  );
  const { profile, frequency, sampleRate, widebandGuide } = rx;
  const { decoder, preset, bleDataChannel, malformedCapable } = rx.receiver;
  const selectedConnection = connectionFromFrame(selectedFrame);
  return (
    <ProtocolPanel
      protocol={profile.short}
      address={{
        value: addressFilter,
        placeholder: addressExample(profile.id),
        onChange: onAddressFilter,
        fromSelected:
          selectedFrame && selectedFrame.source !== '—'
            ? () => onAddressFilter(selectedFrame.source)
            : undefined,
      }}
    >
      {profile.id === 'zigbee' && !!window.zigbeeKeys && <ZigbeeKeys onRevision={onKeysChanged} />}
      {profile.id === 'lora' && !!window.lorawanKeys && <LoRaWanKeys onRevision={onKeysChanged} />}
      {profile.id === 'lora' && (
        <LoraSettings value={rx.loraSettings} onChange={rx.setLoraSettings} disabled={iqBusy} />
      )}
      {profile.id === 'esb' && (
        <EsbSettings value={rx.esbUi} onChange={rx.setEsbUi} disabled={iqBusy} />
      )}
      {profile.id === 'custom' && (
        <CustomSettings
          value={rx.customFormat}
          onChange={rx.setCustomFormat}
          sampleRate={sampleRate}
          disabled={iqBusy}
        />
      )}
      {profile.id === 'lte' && (
        <LteControls
          band={rx.lteBand}
          uplink={rx.lteUplink}
          bandwidth={rx.lteBandwidth}
          frequency={frequency}
          onBandwidth={rx.setLteBandwidth}
          onTune={onTune}
          onPlan={(id, up) => {
            const band = lteBands.find((p) => p.band === id)!;
            const uplink = up && !!band.uplink;
            const range = uplink ? band.uplink! : band.downlink;
            rx.setLteBand(id);
            rx.setLteUplink(uplink);
            onTune(lteFrequency(range, Math.round((range[1] + range[2]) / 2))!);
          }}
        />
      )}
      {profile.id === 'lte' && lteRequiredRate !== undefined && (
        <p className="tuning-note" role="status">
          System information needs {lteRequiredRate} MS/s.{' '}
          <button type="button" disabled={iqBusy} onClick={() => rx.setSampleRate(lteRequiredRate)}>
            Use {lteRequiredRate} MS/s
          </button>
        </p>
      )}
      {(profile.id === 'wifi' || profile.id === 'lte') && (
        <p className="tuning-note">
          {profile.id === 'lte'
            ? decoder === 'lte'
              ? 'Native LTE MIB, system information and paging. Wide cells need enough sampled bandwidth; user traffic and LTE-M are not implemented; NB-IoT has its own profile.'
              : 'Uplink spectrum only; SC-FDMA reception is not implemented.'
            : decoder === 'wifi'
              ? 'Native DSSS/CCK, legacy OFDM and single-stream HT20. Wider channels, VHT/HE/EHT and Wi-Fi decryption are not implemented.'
              : preset?.decoder === 'wifi'
                ? 'Select 20 MS/s for Wi-Fi packet reception.'
                : 'Spectrum only on this channel; its PHY is not implemented.'}
          {widebandGuide && widebandGuide.spacingMHz > sampleRate
            ? ` ${sampleRate} MHz of the ${widebandGuide.spacingMHz} MHz channel is sampled.`
            : ''}
          {profile.id === 'wifi' && widebandGuide && frequency + widebandGuide.spacingMHz / 2 > 6000
            ? ' The channel extends beyond HackRF’s 6 GHz RF range.'
            : ''}
        </p>
      )}
      {profile.id === 'nr' && (
        <p className="tuning-note">
          {decoder === 'nr'
            ? `Native SS/PBCH block search: physical cell ID and CRC-verified MIB of the strongest cell at each sync-raster position within ±${frequency >= 3000 ? '3.1' : '4.9'} MHz. SIB1, paging and user traffic are not implemented.`
            : 'Select 16 or 20 MS/s between 400 MHz and 6 GHz for SS/PBCH block search.'}
        </p>
      )}
      {profile.id === 'nbiot' && (
        <p className="tuning-note">
          {decoder === 'nbiot'
            ? 'Native NB-IoT anchor-carrier search: cell ID from NPSS/NSSS, then the CRC-verified MIB-NB and SIB1-NB. Tuning errors up to ±24 kHz are corrected. Paging, other SIBs and user traffic are not implemented.'
            : 'Select a carrier between 450 and 2690 MHz for NB-IoT reception.'}
        </p>
      )}
      {profile.id === 'rfid' && (
        <p className="tuning-note">
          {decoder === 'rfid'
            ? 'Tune to the reader’s carrier. Reader commands and the tag replies they ask for are decoded at the link rate each Query sets. A hopping reader is heard only while it is on this channel. Receive-only.'
            : 'Select a reader carrier between 840 and 960 MHz for UHF RFID reception.'}
        </p>
      )}
      {profile.id === 'ble' && !bleDataChannel && decoder === 'ble' && (
        <BleAdvertisingControls rx={rx} />
      )}
      {malformedCapable && (
        <label
          className="ble-follow-control"
          title="Also show frames whose checksum is valid but whose header breaks the standard (reserved PDU type or LLID, out-of-range length, reserved PHR bit). Off by default: such frames are rare and usually come from test or proprietary devices. Shown flagged, never mixed with conformant frames silently."
        >
          <input
            type="checkbox"
            checked={rx.malformedFrames}
            onChange={(e) => rx.setMalformedFrames(e.target.checked)}
          />
          Show non-conformant frames
        </label>
      )}
      {profile.id === 'ble' && (bleDataChannel || selectedConnection) && (
        <BleConnectionControls
          rx={rx}
          selectedConnection={selectedConnection}
          onTune={onTune}
          onNotice={onNotice}
        />
      )}
    </ProtocolPanel>
  );
}
