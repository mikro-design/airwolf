import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultLoraSettings } from '../components/LoraSettings';
import { defaultEsbUiSettings } from '../components/EsbSettings';
import type { UwbCapture } from '../components/FswSettings';
import { defaultCustomSettings, type CustomSettings } from '../lib/custom-format';
import { parseEsbAddress } from '../lib/esb';
import { profiles } from '../lib/protocols';
import {
  buildRadioConfig,
  channelGuide,
  deriveReceiver,
  esbReceiverSettings,
  type Backend,
  type SourceMode,
} from '../lib/receiver-config';
import type { BlePhy, RadioConfig, RadioDeviceInfo } from '../lib/types';
import { UWB_DEFAULT_TRIGGER_DBM } from '../lib/uwb';

/**
 * Every receiver choice in the Live analysis sidebar, the radio selected for
 * it, and the RadioConfig they derive. One owner for each setting.
 */
export function useReceiverSettings(mode: SourceMode, setNotice: (message: string) => void) {
  const [profile, setProfile] = useState(profiles.find((p) => p.id === 'zigbee')!);
  const [frequency, setFrequency] = useState(2425),
    [frequencyInput, setFrequencyInput] = useState('2425.000'),
    [sampleRate, setSampleRate] = useState(8),
    // Measured live with a HackRF on BLE channel 37: LNA 40/VGA 30 decoded
    // 736 valid advertisements in 8 s, LNA 16/VGA 20 only 136, while the
    // strongest nearby device stayed far from 8-bit full scale.
    [lna, setLna] = useState(40),
    [vga, setVga] = useState(30),
    [amp, setAmp] = useState(false),
    [antennaPower, setAntennaPower] = useState(false);
  const [backend, setBackend] = useState<Backend>('hackrf');
  const backendRef = useRef(backend);
  backendRef.current = backend;
  const [iioSettings, setIioSettings] = useState<NonNullable<RadioConfig['iio']>>({
    uri: '',
    channel: 0,
    gain: 30,
    gainMode: 'manual',
    bandwidth: 0,
    adcBits: 12,
  });
  const [fswSettings, setFswSettings] = useState<NonNullable<RadioConfig['fsw']>>({
    host: '',
    referenceLevel: -30,
    captureMs: 50,
  });
  const [uwbCapture, setUwbCapture] = useState<UwbCapture>({
    captureMs: 1,
    triggerLevel: UWB_DEFAULT_TRIGGER_DBM,
  });
  const [device, setDevice] = useState<RadioDeviceInfo | null>(null);
  const [deviceSerial, setDeviceSerial] = useState('');
  const [bleFollow, setBleFollow] = useState(false);
  const [bleAuxFollow, setBleAuxFollow] = useState(false);
  const [blePeriodicFollow, setBlePeriodicFollow] = useState(false);
  const [loraSettings, setLoraSettings] = useState({ ...defaultLoraSettings });
  const [esbUi, setEsbUi] = useState({ ...defaultEsbUiSettings });
  const [customFormat, setCustomFormat] = useState<CustomSettings>({ ...defaultCustomSettings });
  const [blePhy, setBlePhy] = useState<BlePhy>('1m');
  const [blePrimaryPhy, setBlePrimaryPhy] = useState<BlePhy>('1m');
  const [bleAuxiliary, setBleAuxiliary] = useState(false);
  // A data channel receives everything by default: advertising-address
  // packets (test setups often advertise off channels 37-39) and connections
  // found from their own traffic.
  const [bleDiscover, setBleDiscover] = useState(true);
  const [malformedFrames, setMalformedFrames] = useState(false);
  const [lteBand, setLteBand] = useState(3),
    [lteUplink, setLteUplink] = useState(false),
    [lteBandwidth, setLteBandwidth] = useState(10);
  const [bleAddress, setBleAddress] = useState(''),
    [bleInit, setBleInit] = useState('');
  const [mask, setMask] = useState<RadioConfig['mask'] | null>(null);

  const widebandGuide = useMemo(
    () =>
      channelGuide(
        profile.id,
        frequency,
        { band: lteBand, uplink: lteUplink, bandwidth: lteBandwidth },
        loraSettings.bandwidth,
      ),
    [profile.id, frequency, lteBand, lteUplink, lteBandwidth, loraSettings.bandwidth],
  );
  // ESB: an empty address is promiscuous (CRC-16 only); a malformed one
  // turns decoding off rather than silently receiving every address.
  const esbAddress = parseEsbAddress(esbUi.address);
  const esbSettings = useMemo(
    () => esbReceiverSettings(esbAddress, esbUi.rate, esbUi.crc),
    [esbAddress, esbUi.rate, esbUi.crc],
  );
  const receiver = deriveReceiver({
    profileId: profile.id,
    frequency,
    sampleRate,
    backend,
    mode,
    lteUplink,
    customFormat,
    esbSettings,
    widebandGuide,
    blePhy,
    blePrimaryPhy,
    bleAuxiliary,
    bleDiscover,
    bleAddress,
    bleInit,
    bleFollow,
    bleAuxFollow,
    blePeriodicFollow,
    malformedFrames,
  });
  const { decoder, ble, malformedFrames: receiverMalformed } = receiver;
  const armedMask = receiver.maskUnavailable ? undefined : (mask ?? undefined);
  const iqConfig = useMemo<RadioConfig>(
    () =>
      buildRadioConfig(
        { frequency, sampleRate, backend, esbSettings },
        {
          lna,
          vga,
          amp,
          antennaPower,
          deviceSerial,
          iio: iioSettings,
          fsw: fswSettings,
          uwb: uwbCapture,
          lora: loraSettings,
          custom: customFormat,
        },
        { decoder, ble, malformedFrames: receiverMalformed },
        armedMask,
      ),
    [
      frequency,
      sampleRate,
      lna,
      vga,
      amp,
      antennaPower,
      decoder,
      ble.accessAddress,
      ble.crcInit,
      ble.phy,
      ble.advertising,
      ble.discover,
      ble.follow,
      ble.auxFollow,
      ble.periodicFollow,
      receiverMalformed,
      loraSettings,
      esbSettings,
      customFormat,
      deviceSerial,
      backend,
      iioSettings,
      fswSettings,
      uwbCapture,
      armedMask,
    ],
  );
  const needsDeviceSelection =
    backend === 'pluto'
      ? !device?.available || !iioSettings.uri
      : backend === 'fsw'
        ? !device?.available || !fswSettings.host
        : !device ||
          (!!device.serials &&
            ((!deviceSerial && device.serials.length > 1) ||
              device.serials.filter((serial) => serial === deviceSerial).length > 1));
  function applyDeviceInfo(info: RadioDeviceInfo) {
    if (backendRef.current !== 'hackrf') return;
    // The background check repeats itself: only a change renders.
    setDevice((current) => (JSON.stringify(current) === JSON.stringify(info) ? current : info));
    // Preserve an explicit selection across unplug/reorder; never substitute another board.
    setDeviceSerial((current) => current || (info.serials?.length === 1 ? info.serials[0] : ''));
  }
  /** Lists HackRF boards again; other receivers report their own device. */
  function refreshHackrfDevices() {
    void window.radio
      ?.info()
      .then(applyDeviceInfo)
      .catch((error) => setNotice(`Device list unavailable: ${(error as Error).message}`));
  }
  useEffect(() => {
    if (!window.radio) return;
    window.radio
      .info()
      .then(applyDeviceInfo)
      .catch((e) => setNotice(`Device list unavailable: ${(e as Error).message}`));
  }, []);
  /** The background USB check while idle: a board plugged in or unplugged shows by itself. */
  function checkHackrfDevices() {
    void window.radio
      ?.info()
      .then(applyDeviceInfo)
      .catch(() => {});
  }
  /** Switches the receiver hardware; following needs a HackRF, so it turns off. */
  function changeBackend(next: Backend) {
    backendRef.current = next;
    setBackend(next);
    setDevice(null);
    setBleFollow(false);
    setBleAuxFollow(false);
    setBlePeriodicFollow(false);
    if (next === 'hackrf') refreshHackrfDevices();
  }
  /** Refresh button: the selected receiver's device, said in the notice bar. */
  function refreshDevice() {
    (backend === 'fsw' && !fswSettings.host
      ? Promise.resolve({
          available: false,
          details: 'Enter the FSW address, then Connect.',
        })
      : window.radio?.info(
          backend === 'pluto'
            ? {
                backend: 'pluto',
                ...(iioSettings.uri ? { uri: iioSettings.uri } : {}),
              }
            : backend === 'fsw'
              ? { backend: 'fsw', uri: fswSettings.host }
              : undefined,
        )
    )
      ?.then((d) => {
        if (backend !== 'hackrf') {
          if (backendRef.current === backend) setDevice(d);
        } else applyDeviceInfo(d);
        setNotice(d.details);
      })
      .catch((e) => setNotice(`Device list unavailable: ${(e as Error).message}`));
  }
  return {
    profile,
    setProfile,
    frequency,
    setFrequency,
    frequencyInput,
    setFrequencyInput,
    sampleRate,
    setSampleRate,
    lna,
    setLna,
    vga,
    setVga,
    amp,
    setAmp,
    antennaPower,
    setAntennaPower,
    backend,
    backendRef,
    changeBackend,
    iioSettings,
    setIioSettings,
    fswSettings,
    setFswSettings,
    uwbCapture,
    setUwbCapture,
    device,
    setDevice,
    deviceSerial,
    setDeviceSerial,
    needsDeviceSelection,
    refreshDevice,
    checkHackrfDevices,
    bleFollow,
    setBleFollow,
    bleAuxFollow,
    setBleAuxFollow,
    blePeriodicFollow,
    setBlePeriodicFollow,
    loraSettings,
    setLoraSettings,
    esbUi,
    setEsbUi,
    esbSettings,
    customFormat,
    setCustomFormat,
    blePhy,
    setBlePhy,
    blePrimaryPhy,
    setBlePrimaryPhy,
    bleAuxiliary,
    setBleAuxiliary,
    bleDiscover,
    setBleDiscover,
    malformedFrames,
    setMalformedFrames,
    lteBand,
    setLteBand,
    lteUplink,
    setLteUplink,
    lteBandwidth,
    setLteBandwidth,
    bleAddress,
    setBleAddress,
    bleInit,
    setBleInit,
    mask,
    setMask,
    armedMask,
    widebandGuide,
    receiver,
    iqConfig,
  };
}

export type ReceiverSettings = ReturnType<typeof useReceiverSettings>;
