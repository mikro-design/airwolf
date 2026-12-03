// Agent radio control: argument checks in the window, and the opt-in gate and
// request routing in the main process.
import { describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';
import { maskChange, receiverChange, recordSeconds } from '../src/lib/agent-control';
const require = createRequire(import.meta.url);
const { createControl, OFF } = require('../electron/tee-control.cjs');

describe('agent arguments', () => {
  test('receiver changes are checked like the controls', () => {
    expect(
      receiverChange({ protocol: 'zigbee', frequency_mhz: 2405, sample_rate_msps: 8 }, 'hackrf'),
    ).toEqual({ protocol: 'zigbee', frequency: 2405, sampleRate: 8 });
    expect(receiverChange({ lna_db: 32, vga_db: 20, amp: true }, 'hackrf')).toEqual({
      lna: 32,
      vga: 20,
      amp: true,
    });
    // With UWB already chosen, a UWB channel needs no protocol argument.
    expect(receiverChange({ frequency_mhz: 7987.2 }, 'fsw', 'uwb').frequency).toBe(7987.2);
    expect(() => receiverChange({ frequency_mhz: 7987.2 }, 'fsw', 'ble')).toThrow(/1 to 6000/);
    expect(receiverChange({ protocol: 'uwb', frequency_mhz: 7987.2 }, 'fsw').frequency).toBe(
      7987.2,
    );
    for (const [args, message] of [
      [{}, /Nothing/],
      [{ protocol: 'zwave' }, /protocol must be one of/],
      [{ protocol: 'ble; rm' }, /protocol/],
      [{ frequency_mhz: 7000 }, /1 to 6000/],
      [{ frequency_mhz: '2405' }, /number/],
      [{ sample_rate_msps: 12 }, /8, 10, 16, 20/],
      [{ lna_db: 30 }, /steps of 8/],
      [{ vga_db: 63 }, /steps of 2/],
      [{ amp: 1 }, /true or false/],
      [{ gain: 3 }, /Unknown argument gain/],
    ] as const)
      expect(() => receiverChange(args as never, 'hackrf')).toThrow(message);
    expect(() => receiverChange({ lna_db: 16 }, 'pluto')).toThrow(/HackRF/);
  });
  test('radio, ESB settings and a BLE connection are checked like their panels', () => {
    expect(receiverChange({ radio: 'pluto' }, 'hackrf')).toEqual({ radio: 'pluto' });
    // Gains follow the radio the change switches to.
    expect(() => receiverChange({ radio: 'pluto', lna_db: 16 }, 'hackrf')).toThrow(/HackRF/);
    expect(receiverChange({ radio: 'hackrf', lna_db: 16 }, 'pluto')).toEqual({
      radio: 'hackrf',
      lna: 16,
    });
    expect(() => receiverChange({ radio: 'fsw' }, 'hackrf')).toThrow(/hackrf, pluto/);

    const esb = {
      currentProtocol: 'esb',
      esb: { rate: '2m' as const, address: '', crc: 2 as const },
    };
    expect(
      receiverChange({ esb_rate: '1m', esb_address: '0xE7E7E7E7E7', esb_crc: 1 }, 'hackrf', esb),
    ).toEqual({ esb: { rate: '1m', address: 'e7e7e7e7e7', crc: 1 } });
    expect(receiverChange({ esb_address: '' }, 'hackrf', esb)).toEqual({ esb: { address: '' } });
    expect(
      receiverChange({ protocol: 'esb', esb_rate: '250k' }, 'pluto', { currentProtocol: 'ble' }),
    ).toEqual({ protocol: 'esb', esb: { rate: '250k' } });
    for (const [args, message] of [
      [{ esb_rate: '4m' }, /250k, 1m, 2m/],
      [{ esb_address: 'e7e7' }, /3 to 5 bytes/],
      [{ esb_address: 7 }, /3 to 5 bytes/],
      [{ esb_crc: 3 }, /1 or 2/],
      [{ esb_crc: 1 }, /needs esb_address/],
    ] as const)
      expect(() => receiverChange(args as never, 'hackrf', esb)).toThrow(message);
    expect(() => receiverChange({ esb_rate: '1m' }, 'hackrf', 'ble')).toThrow(/esb protocol/);

    const ble = { currentProtocol: 'ble', frequency: 2424 };
    expect(
      receiverChange({ ble_access_address: '0x71764129', ble_crc_init: '555555' }, 'hackrf', ble),
    ).toEqual({ bleConnection: { address: '71764129', crcInit: '555555' } });
    expect(receiverChange({ ble_access_address: '', ble_crc_init: '' }, 'hackrf', ble)).toEqual({
      bleConnection: null,
    });
    // Tuning to a data channel in the same call is enough.
    expect(
      receiverChange(
        { frequency_mhz: 2440, ble_access_address: 'AA08192B', ble_crc_init: 'C4C181' },
        'pluto',
        { currentProtocol: 'ble', frequency: 2402 },
      ).bleConnection,
    ).toEqual({ address: 'AA08192B', crcInit: 'C4C181' });
    for (const [args, context, message] of [
      [{ ble_access_address: '71764129' }, ble, /together/],
      [{ ble_access_address: '7176412', ble_crc_init: '555555' }, ble, /8 hex/],
      [{ ble_access_address: '71764129', ble_crc_init: '5555' }, ble, /6 hex/],
      [{ ble_access_address: '8E89BED6', ble_crc_init: '555555' }, ble, /advertising access/],
      [
        { ble_access_address: '71764129', ble_crc_init: '555555' },
        { currentProtocol: 'ble', frequency: 2402 },
        /data channel/,
      ],
      [
        { ble_access_address: '71764129', ble_crc_init: '555555' },
        { currentProtocol: 'zigbee', frequency: 2424 },
        /apply to ble/,
      ],
    ] as const)
      expect(() => receiverChange(args as never, 'hackrf', context)).toThrow(message);
  });
  test('a mask covers the sampled band unless told otherwise', () => {
    expect(maskChange({ level_dbfs: -40 }, 2440, 8)).toEqual({
      points: [
        [2436000000, -40],
        [2444000000, -40],
      ],
      preMs: 20,
      postMs: 80,
    });
    expect(
      maskChange(
        { level_dbfs: -30, low_mhz: 2401, high_mhz: 2403, pre_ms: 5, post_ms: 10 },
        2402,
        8,
      ),
    ).toMatchObject({
      points: [
        [2401000000, -30],
        [2403000000, -30],
      ],
      preMs: 5,
      postMs: 10,
    });
    expect(maskChange({ off: true }, 2440, 8)).toBeNull();
    expect(() => maskChange({ off: true, level_dbfs: -3 }, 2440, 8)).toThrow();
    expect(() => maskChange({}, 2440, 8)).toThrow(/level_dbfs/);
    expect(() => maskChange({ level_dbfs: -40, post_ms: 300 }, 2440, 8)).toThrow(/250/);
    expect(() => maskChange({ level_dbfs: -40, low_mhz: 2450, high_mhz: 2440 }, 2440, 8)).toThrow();
  });
  test('IQ takes are 0 to 60 s', () => {
    expect(recordSeconds({ seconds: 2.5 })).toBe(2.5);
    for (const seconds of [0, -1, 61, NaN, '5'])
      expect(() => recordSeconds({ seconds } as never)).toThrow();
  });
});

describe('the control gate', () => {
  const setup = (answer?: (m: any) => unknown) => {
    const sent: any[] = [];
    const control = createControl({
      send: (m: any) => {
        sent.push(m);
        if (answer) queueMicrotask(() => control.settle(m.id, answer(m)));
      },
      ready: () => true,
      timeoutMs: 50,
    });
    return { control, sent };
  };
  test('off by default: settings can be read, nothing changed', async () => {
    const { control, sent } = setup(() => ({ result: { protocol: 'zigbee' } }));
    expect(control.allowed).toBe(false);
    expect(await control.request({ action: 'state' })).toEqual({
      protocol: 'zigbee',
      controlAllowed: false,
    });
    for (const action of [
      'set_receiver',
      'start_receiver',
      'stop_receiver',
      'record_iq',
      'set_mask',
    ])
      await expect(control.request({ action, args: {} })).rejects.toThrow(OFF);
    // Only the state request reached the window.
    expect(sent.map((m) => m.action)).toEqual(['state']);
  });
  test('allowed: requests reach the window and its answer or error comes back', async () => {
    const { control, sent } = setup((m) =>
      m.action === 'start_receiver'
        ? { error: 'No radio is selected' }
        : { result: { ok: m.args } },
    );
    control.setAllowed(true);
    expect(
      await control.request({ action: 'set_receiver', args: { frequency_mhz: 2405 } }),
    ).toEqual({
      ok: { frequency_mhz: 2405 },
    });
    await expect(control.request({ action: 'start_receiver' })).rejects.toThrow('No radio');
    expect(sent.map((m) => [m.action, m.args])).toEqual([
      ['set_receiver', { frequency_mhz: 2405 }],
      ['start_receiver', {}],
    ]);
    control.setAllowed('yes');
    expect(control.allowed).toBe(false);
  });
  test('malformed requests never reach the window; a silent window times out', async () => {
    const { control, sent } = setup();
    control.setAllowed(true);
    await expect(control.request({ action: 'transmit' })).rejects.toThrow(/Unknown control action/);
    await expect(control.request({ action: 'set_mask', args: [] })).rejects.toThrow(/object/);
    await expect(
      control.request({ action: 'set_mask', args: { x: 'y'.repeat(5000) } }),
    ).rejects.toThrow(/too large/);
    expect(sent).toEqual([]);
    vi.useFakeTimers();
    const pending = control.request({ action: 'stop_receiver' });
    const caught = pending.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(60);
    expect(await caught).toBe('The Airwolf window did not answer');
    vi.useRealTimers();
    // A late answer is ignored.
    control.settle(sent[0].id, { result: 1 });
  });
  test('not ready: refused before sending', async () => {
    const control = createControl({ send: () => {}, ready: () => false });
    control.setAllowed(true);
    await expect(control.request({ action: 'stop_receiver' })).rejects.toThrow(/not ready/);
  });
});
