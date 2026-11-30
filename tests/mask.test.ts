// Frequency-mask trigger: mask shapes, Electron validation, and the whole
// live path through the production receiver on a fake HackRF: Zigbee bursts
// cross the mask, each becomes an IQ take that is the fixture byte for byte,
// and replaying a take decodes the frame.
import { describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { flatMask, learnedMask, maskLevel } from '../src/lib/mask';
const require = createRequire(import.meta.url);
const { createRadio, validate, validateMaskTrigger } = require('../electron/radio.cjs');
const { createIqCapture } = require('../electron/iq-capture.cjs');

describe('mask shapes', () => {
  test('a flat mask spans the given band at one level', () => {
    const points = flatMask(2400, 2408, -40);
    expect(points).toEqual([
      [2400000000, -40],
      [2408000000, -40],
    ]);
    expect(maskLevel(points, 2404)).toBe(-40);
    expect(maskLevel(points, 2399.9)).toBeNull();
    expect(() => flatMask(2400, 2400, -40)).toThrow();
  });
  test('a learned mask stays above every held level, with the margin', () => {
    const n = 2048;
    const held = Array.from({ length: n }, (_, i) => -70 + 5 * Math.sin(i / 7));
    held[1000] = -12; // one narrow peak
    const points = learnedMask(held, 2440, 8, 6);
    expect(points.length).toBeLessThanOrEqual(1024);
    expect(points[0][0]).toBe(2436000000);
    for (let i = 1; i < points.length; i++) expect(points[i][0]).toBeGreaterThan(points[i - 1][0]);
    // At every bin, the interpolated mask is at least the held level + margin.
    for (let i = 0; i < n; i++) {
      const level = maskLevel(points, 2440 + (i / n - 0.5) * 8);
      expect(level).not.toBeNull();
      expect(level!).toBeGreaterThanOrEqual(held[i] + 6 - 1e-6);
    }
    expect(() => learnedMask([], 2440, 8, 6)).toThrow(/Max hold/);
  });
});

describe('mask settings and events', () => {
  const base = { frequency: 2440, sampleRate: 8, lna: 16, vga: 20, decoder: 'none' };
  const mask = { points: flatMask(2436, 2444, -40), preMs: 20, postMs: 50 };
  test('valid masks pass; malformed ones are refused', () => {
    expect(() => validate({ ...base, mask })).not.toThrow();
    for (const bad of [
      { ...mask, points: [[2436000000, -40]] },
      { ...mask, points: [mask.points[1], mask.points[0]] },
      { ...mask, points: [[2436000000.5, -40], mask.points[1]] },
      { ...mask, points: [mask.points[0], [2444000000, 60]] },
      { ...mask, preMs: 251 },
      { ...mask, postMs: -1 },
      { ...mask, points: 'x' },
    ])
      expect(() => validate({ ...base, mask: bad })).toThrow();
    expect(() => validate({ ...base, mask, bleFollow: true, decoder: 'ble' })).toThrow(
      /fixed tuning/,
    );
  });
  test('trigger events must name a recording in the mask folder', () => {
    const event = {
      version: 1,
      type: 'mask-trigger',
      trigger: 1,
      path: '/takes/.mask-1/mask-1.iq',
      firstSample: 10,
      endSample: 100,
      triggerFirstSample: 40,
      triggerEndSample: 60,
      frequencyHz: 2440000000,
      levelDb: -10,
      maskDb: -40,
      epochMs: 1e12,
      error: '',
    };
    expect(validateMaskTrigger(event, '/takes/.mask-1')).toBe(event);
    for (const bad of [
      { path: '/elsewhere/mask-1.iq' },
      { path: '/takes/.mask-1/../x/mask-1.iq' },
      { path: '/takes/.mask-1/other.iq' },
      { endSample: 10 },
      { epochMs: null },
      { triggerEndSample: 40 },
    ])
      expect(() => validateMaskTrigger({ ...event, ...bad }, '/takes/.mask-1')).toThrow();
    // A trigger that was not kept carries no recording.
    expect(() =>
      validateMaskTrigger(
        { ...event, path: '', firstSample: 0, endSample: 0, error: 'gap' },
        '/takes/.mask-1',
      ),
    ).not.toThrow();
  });
});

const binary = (name: string) =>
  ['native/build', 'native/build/Release', 'native/build/bin']
    .map((d) => resolve(d, name + (process.platform === 'win32' ? '.exe' : '')))
    .find(existsSync);
const radioBinary = binary('airwolf-follow-transport-tests');
const iqBinary = binary('airwolf-iq');

describe.skipIf(!radioBinary || !iqBinary)('mask trigger through the receiver', () => {
  test('each Zigbee burst becomes an exact IQ take that replays to the frame', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'airwolf-mask-'));
    const saved = {
      radio: process.env.AIRWOLF_RADIO_PATH,
      fake: process.env.AIRWOLF_FAKE_IQ_FILE,
      iq: process.env.AIRWOLF_IQ_PATH,
    };
    try {
      const expected = JSON.parse(
        execFileSync(
          'python3',
          [
            'native/tests/reception_fixtures.py',
            directory,
            binary('lte/airwolf-lte-fixture') ?? '',
          ],
          {
            encoding: 'utf8',
          },
        ),
      ).zigbee as string;
      // Three bursts 150 ms apart in silence, starting 100 ms into the fixture.
      const one = await readFile(join(directory, 'zigbee.iq'));
      const RATE = 8e6,
        spacing = 0.15 * RATE * 2,
        lead = 0.1 * RATE * 2;
      const fixture = Buffer.alloc(lead + 3 * spacing + 0.2 * RATE * 2);
      for (let k = 0; k < 3; k++) one.copy(fixture, lead + k * spacing);
      await writeFile(join(directory, 'bursts.iq'), fixture);
      process.env.AIRWOLF_RADIO_PATH = radioBinary;
      process.env.AIRWOLF_FAKE_IQ_FILE = join(directory, 'bursts.iq');
      process.env.AIRWOLF_IQ_PATH = iqBinary;

      let service: any,
        failed = '';
      const live: any[] = [],
        triggers: any[] = [];
      const states: any[] = [];
      const radio = createRadio(
        () => {},
        (status: any) => {
          if (status.state === 'error') failed = status.message;
          service?.onStatus(status);
        },
        undefined,
        (packet: any) => {
          live.push(packet);
          service?.onPacket(packet);
        },
        (recording: any) => service?.onRecording(recording),
        () => {},
        (event: any, config: any) => {
          triggers.push(event);
          service.onMaskTrigger(event, config);
        },
      );
      service = createIqCapture({
        directory: join(directory, 'takes'),
        radio,
        emit: (state: any) => states.push(state),
      });
      const config = {
        frequency: 2440,
        sampleRate: 8,
        lna: 16,
        vga: 20,
        decoder: 'zigbee',
        mask: { points: flatMask(2436, 2444, -30), preMs: 20, postMs: 30 },
      };
      radio.setMaskDirectory(await service.prepareMask());
      await radio.start(config);
      const deadline = Date.now() + 20000;
      while (
        (states.at(-1)?.maskTakes ?? 0) + (states.at(-1)?.maskError ? 1 : 0) < 3 &&
        !failed &&
        Date.now() < deadline
      )
        await new Promise((r) => setTimeout(r, 50));
      await radio.stop();
      expect(failed).toBe('');
      const state = states.at(-1);
      expect(state.maskError).toBeUndefined();
      expect(triggers.map((t) => t.error)).toEqual(['', '', '']);
      expect(state.maskTakes).toBe(3);
      // The receiver's own folder holds nothing once each recording is a take.
      expect(
        (await readdir(join(directory, 'takes', `.mask-${process.pid}`))).filter((n) =>
          n.endsWith('.iq'),
        ),
      ).toEqual([]);

      const takes = state.captures.filter((c: any) => c.reason === 'mask');
      expect(takes).toHaveLength(3);
      const FIXTURE_START = 20000 * 8; // the fake places a fixture at 20 ms
      for (const [k, summary] of [...takes].reverse().entries()) {
        const take = await service.take(summary.id);
        const trigger = triggers[k];
        expect(take.samples).toBe(trigger.endSample - trigger.firstSample);
        expect(take.trigger.frequencyHz).toBe(trigger.frequencyHz);
        expect(take.config.mask).toBeUndefined();
        expect(take.name).toMatch(/^Mask trigger · 24\d\d\.\d{3} MHz · /);
        // Byte for byte the fixture around burst k.
        const bytes = await readFile(join(directory, 'takes', take.id, 'samples.iq'));
        const offset = 2 * (trigger.firstSample - FIXTURE_START);
        expect(offset).toBeGreaterThanOrEqual(0);
        expect(bytes.equals(fixture.subarray(offset, offset + bytes.length))).toBe(true);
        const burst = lead + k * spacing;
        expect(offset).toBeLessThanOrEqual(burst - 2 * 0.02 * RATE + 4096);
        expect(offset + bytes.length).toBeGreaterThanOrEqual(burst + one.length);
        // Replaying only the take decodes the Zigbee frame.
        const replay = await service.decode(take.id, 0, take.samples);
        expect(replay.packets.map((p: any) => Buffer.from(p.bytes).toString('hex'))).toEqual([
          expected,
        ]);
        expect(replay.packets[0].integrity).toBe('valid');
      }
      // The live receiver decoded the same frames.
      expect(live.filter((p) => p.protocol === 'zigbee')).toHaveLength(3);
    } finally {
      for (const [key, value] of [
        ['AIRWOLF_RADIO_PATH', saved.radio],
        ['AIRWOLF_FAKE_IQ_FILE', saved.fake],
        ['AIRWOLF_IQ_PATH', saved.iq],
      ] as const)
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      await rm(directory, { recursive: true, force: true });
    }
  }, 60000);
});
