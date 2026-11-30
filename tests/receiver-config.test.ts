import { describe, expect, it } from 'vitest';
import { defaultCustomSettings } from '../src/lib/custom-format';
import { receiverPreset } from '../src/lib/receiver';
import {
  buildRadioConfig,
  deriveReceiver,
  demoDecoder,
  esbReceiverSettings,
  profileSampleRate,
  receiverKey,
  type ReceiverChoices,
} from '../src/lib/receiver-config';

const choices = (overrides: Partial<ReceiverChoices> = {}): ReceiverChoices => ({
  profileId: 'zigbee',
  frequency: 2425,
  sampleRate: 8,
  backend: 'hackrf',
  mode: 'live',
  lteUplink: false,
  customFormat: { ...defaultCustomSettings },
  esbSettings: { rate: '2m', crc: 2 },
  widebandGuide: undefined,
  blePhy: '1m',
  blePrimaryPhy: '1m',
  bleAuxiliary: false,
  bleDiscover: true,
  bleAddress: '',
  bleInit: '',
  bleFollow: false,
  bleAuxFollow: false,
  blePeriodicFollow: false,
  malformedFrames: false,
  ...overrides,
});

describe('receiver configuration', () => {
  it('treats absent and false options as the same receiver', () => {
    expect(receiverKey({ frequency: 2425, sampleRate: 8, lna: 40, vga: 30, amp: false })).toBe(
      receiverKey({ vga: 30, lna: 40, sampleRate: 8, frequency: 2425 }),
    );
  });

  it('ignores an explicit advertising flag on a primary BLE channel only', () => {
    const base = { frequency: 2402, sampleRate: 8, lna: 40, vga: 30, decoder: 'ble' as const };
    expect(receiverKey({ ...base, bleAdvertising: true })).toBe(receiverKey(base));
    const data = { ...base, frequency: 2404 };
    expect(receiverKey({ ...data, bleAdvertising: true })).not.toBe(receiverKey(data));
  });

  it('has synthetic demo frames only for demo-capable decoders', () => {
    expect(demoDecoder(receiverPreset('zigbee', 2425))).toBe('zigbee');
    expect(demoDecoder(receiverPreset('wifi', 2437))).toBeUndefined();
    expect(demoDecoder(undefined)).toBeUndefined();
  });

  it('gives each protocol its own sample rate', () => {
    expect(profileSampleRate('ble', false)).toBe(8);
    expect(profileSampleRate('ble', true)).toBe(20);
    expect(profileSampleRate('wifi', false)).toBe(20);
  });

  it('turns ESB decoding off for a malformed address', () => {
    expect(esbReceiverSettings(null, '2m', 1)).toBeUndefined();
    expect(esbReceiverSettings(undefined, '1m', 1)).toEqual({ rate: '1m', crc: 2 });
    expect(esbReceiverSettings('e7e7e7', '1m', 1)).toEqual({
      rate: '1m',
      address: 'e7e7e7',
      crc: 1,
    });
  });

  it('derives the decoder and its BLE flags', () => {
    expect(deriveReceiver(choices()).decoder).toBe('zigbee');
    const follow = deriveReceiver(
      choices({ profileId: 'ble', frequency: 2402, sampleRate: 20, bleFollow: true }),
    );
    expect(follow.decoder).toBe('ble');
    expect(follow.ble).toMatchObject({ phy: '1m', follow: true, auxFollow: false });
    expect(follow.maskUnavailable).toBe('The mask trigger needs fixed tuning: turn off following');
    // Following needs a HackRF.
    expect(
      deriveReceiver(
        choices({ profileId: 'ble', frequency: 2402, backend: 'pluto', bleFollow: true }),
      ).ble.follow,
    ).toBe(false);
    expect(deriveReceiver(choices({ profileId: 'wifi', frequency: 2437 })).decoder).toBe('none');
    expect(deriveReceiver(choices({ mode: 'demo' })).maskUnavailable).toBe(
      'The mask trigger records from live reception',
    );
  });

  it('builds the radio configuration for the selected hardware', () => {
    const r = deriveReceiver(choices());
    const hw = {
      lna: 40,
      vga: 30,
      amp: true,
      antennaPower: false,
      deviceSerial: 'abc',
      iio: {
        uri: '',
        channel: 0,
        gain: 30,
        gainMode: 'manual' as const,
        bandwidth: 0,
        adcBits: 12,
      },
      fsw: { host: 'fsw', referenceLevel: -30, captureMs: 50 },
      uwb: { captureMs: 1, triggerLevel: -40 },
      lora: {} as never,
      custom: { ...defaultCustomSettings },
    };
    const hackrf = buildRadioConfig(
      { frequency: 2425, sampleRate: 8, backend: 'hackrf', esbSettings: undefined },
      hw,
      r,
      undefined,
    );
    expect(hackrf).toMatchObject({
      amp: true,
      serial: 'abc',
      decoder: 'zigbee',
      backend: 'hackrf',
    });
    expect(hackrf.iio).toBeUndefined();
    const pluto = buildRadioConfig(
      { frequency: 2425, sampleRate: 8, backend: 'pluto', esbSettings: undefined },
      hw,
      r,
      undefined,
    );
    expect(pluto.amp).toBeUndefined();
    expect(pluto.serial).toBeUndefined();
    expect(pluto.iio).toBe(hw.iio);
  });
});
