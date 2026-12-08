// Fuzzing the JavaScript parsers that read untrusted input: capture files a
// person opens (readPcap, PCAP and PCAPNG) and the native workers' event
// stream (eventReader and the validators behind it). Seeds are real: events
// the unit tests' native runs produced (tests/fixtures/native-events.jsonl),
// and captures written from them. Mutations are seeded, so a failure repeats;
// AIRWOLF_FUZZ_RUNS and AIRWOLF_FUZZ_SEED widen a run.
//
// The oracle: a parser accepts an input or rejects it with a plain Error that
// it threw on purpose. A TypeError or RangeError means it read a field or a
// byte it had not checked, so a malformed input reached unchecked code.
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readPcap, writePcap, writePcapng, pcapUnsupported } from '../src/lib/capture';
import { demoFrames } from '../src/lib/demo';
import { iqFrame } from '../src/lib/iq';
import type { Frame, NativePacket, Protocol } from '../src/lib/types';
const require = createRequire(import.meta.url);
const { eventReader, validateMaskTrigger } = require('../electron/radio-events.cjs');

const RUNS = Number(process.env.AIRWOLF_FUZZ_RUNS ?? 3000);
const SEED = Number(process.env.AIRWOLF_FUZZ_SEED ?? 1);

function random(seed: number) {
  // mulberry32
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]) => items[below(items.length)];
  return { next, below, pick };
}
type Random = ReturnType<typeof random>;

/** Not one of the parser's own rejections. */
const unexpected = (error: unknown) =>
  !(error instanceof Error) || error.constructor !== Error || !error.message;

const events: Record<string, unknown>[] = readFileSync(
  new URL('./fixtures/native-events.jsonl', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));

// --- JSON events ------------------------------------------------------------

const numbers = [0, -1, 1, 0.5, -0.5, 2 ** 31, 2 ** 32, 2 ** 53, -(2 ** 53), 1e308, -1e308, 1e-300];
const strings = ['', 'x', 'ble', 'packet', '00', 'zz', 'ff'.repeat(300), '\u0000', '1e3', 'NaN'];
function value(r: Random, depth = 0): unknown {
  switch (r.below(depth > 1 ? 5 : 7)) {
    case 0:
      return null;
    case 1:
      return r.next() < 0.5;
    case 2:
      return r.pick(numbers);
    case 3:
      return r.pick(strings);
    case 4:
      return r.next() * 2e6 - 1e6;
    case 5:
      return Array.from({ length: r.below(4) }, () => value(r, depth + 1));
    default:
      return { [r.pick(['type', 'version', 'bytes', 'protocol', 'x'])]: value(r, depth + 1) };
  }
}
function paths(node: unknown, prefix: (string | number)[] = [], out: (string | number)[][] = []) {
  if (node && typeof node === 'object') {
    for (const [key, child] of Object.entries(node)) {
      const path = [...prefix, Array.isArray(node) ? Number(key) : key];
      out.push(path);
      if (out.length < 4000) paths(child, path, out);
    }
  }
  return out;
}
function mutateEvent(event: unknown, r: Random): unknown {
  const copy = structuredClone(event) as Record<string, unknown>;
  const steps = 1 + r.below(3);
  for (let s = 0; s < steps; s++) {
    const all = paths(copy).filter((p) => p[0] !== 'type' || r.next() < 0.05);
    if (!all.length) break;
    const path = r.pick(all);
    const parent = path.slice(0, -1).reduce<unknown>((o, k) => (o as never)[k], copy) as Record<
      string | number,
      unknown
    >;
    const key = path.at(-1)!;
    const old = parent[key];
    switch (r.below(6)) {
      case 0:
        if (Array.isArray(parent)) parent.splice(Number(key), 1);
        else delete parent[key];
        break;
      case 1:
        parent[key] = value(r);
        break;
      case 2:
        if (typeof old === 'number')
          parent[key] = r.pick([
            old + 1,
            old - 1,
            -old,
            old * 1000,
            old / 3,
            Math.trunc(old) + 0.5,
          ]);
        else parent[key] = value(r);
        break;
      case 3:
        if (typeof old === 'string')
          parent[key] = r.pick([
            old.slice(0, r.below(old.length + 1)),
            old + r.pick(['0', 'g', '=', 'A']),
            old.slice(1),
            old.toUpperCase(),
          ]);
        else parent[key] = r.pick(strings);
        break;
      case 4:
        if (Array.isArray(old)) {
          if (old.length && r.next() < 0.5) old.splice(r.below(old.length), 1);
          else old.push(old.length ? structuredClone(r.pick(old)) : value(r));
        } else parent[key] = [old];
        break;
      default: {
        // Another event's field of the same name: plausible but inconsistent.
        const donor = r.pick(events) as Record<string, unknown>;
        if (typeof key === 'string' && key in donor) parent[key] = structuredClone(donor[key]);
        else parent[key] = value(r);
      }
    }
  }
  return copy;
}

describe('native event stream', () => {
  test('the corpus covers every event type and packet protocol', () => {
    const kinds = new Set(events.map((e) => `${e.type}:${e.type === 'packet' ? e.protocol : ''}`));
    for (const kind of ['follow', 'aux-follow', 'periodic-follow', 'sweep', 'spectrum'])
      expect([...kinds].some((k) => k.startsWith(`${kind}:`))).toBe(true);
    for (const protocol of ['ble', 'zigbee', '15p4', 'wifi', 'lte', 'gps', 'lora', 'esb', 'dsrc'])
      expect(kinds.has(`packet:${protocol}`)).toBe(true);
  });

  test('every seed is accepted unchanged', () => {
    const accepted: unknown[] = [];
    const read = eventReader(
      (event: unknown) => accepted.push(event),
      (error: Error) => {
        throw error;
      },
    );
    for (const event of events)
      if (event.type !== 'mask-trigger') read(Buffer.from(`${JSON.stringify(event)}\n`));
    expect(accepted).toHaveLength(events.filter((e) => e.type !== 'mask-trigger').length);
  });

  test(`${RUNS} mutated events are accepted or rejected on purpose (seed ${SEED})`, () => {
    const r = random(SEED);
    const failures: string[] = [];
    let accepted = 0,
      rejected = 0;
    for (let n = 0; n < RUNS; n++) {
      const seed = r.pick(events);
      const event = mutateEvent(seed, r);
      const line = JSON.stringify(event);
      let error: unknown;
      try {
        if ((event as { type?: unknown })?.type === 'mask-trigger')
          validateMaskTrigger(event, '/tmp/airwolf-fuzz');
        else
          eventReader(
            (accepted_: { type?: string }) => {
              ++accepted;
              // What the validator accepts, the window turns into a frame.
              if (accepted_.type === 'packet') {
                try {
                  iqFrame(accepted_ as unknown as NativePacket, 1);
                } catch (e) {
                  throw new TypeError(
                    `accepted, but the window cannot show it: ${(e as Error).message}`,
                    { cause: e },
                  );
                }
              }
            },
            (e: Error) => {
              error = e;
            },
          )(Buffer.from(`${line}\n`));
      } catch (e) {
        error = e;
      }
      if (error && unexpected(error))
        failures.push(
          `${(error as Error)?.name}: ${(error as Error)?.message}\n  ${line.slice(0, 600)}`,
        );
      else if (error) ++rejected;
    }
    // One example per distinct error.
    const distinct = [...new Map(failures.map((f) => [f.split('\n')[0], f])).values()];
    expect(distinct, distinct.join('\n\n')).toEqual([]);
    // The mutations reach both outcomes.
    expect(accepted).toBeGreaterThan(RUNS / 20);
    expect(rejected).toBeGreaterThan(RUNS / 5);
  });
});

// --- Capture files ------------------------------------------------------------

function captureSeeds(): Uint8Array[] {
  const frames: Frame[] = events
    .filter((e) => e.type === 'packet')
    .map((e, i) => iqFrame(e as unknown as NativePacket, i + 1));
  const seeds: Uint8Array[] = [];
  const byProtocol = new Map<Protocol, Frame[]>();
  for (const f of frames) byProtocol.set(f.protocol, [...(byProtocol.get(f.protocol) ?? []), f]);
  for (const protocol of ['zigbee', 'ble', 'enocean', 'enocean2'] as Protocol[])
    byProtocol.set(protocol, [
      ...(byProtocol.get(protocol) ?? []),
      ...demoFrames(protocol).slice(0, 6),
    ]);
  for (const list of byProtocol.values()) {
    const exportable = list.filter((f) => !pcapUnsupported(f));
    if (!exportable.length) continue;
    try {
      seeds.push(writePcap(exportable));
    } catch {
      // More than one link type: PCAPNG only.
    }
    seeds.push(writePcapng(exportable));
  }
  seeds.push(writePcapng(frames.filter((f) => !pcapUnsupported(f))));
  return seeds;
}

const interesting = [0, 1, 0x7f, 0x80, 0xff];
function mutateBytes(seed: Uint8Array, r: Random, seeds: Uint8Array[]): Uint8Array {
  const data = Array.from(seed);
  const steps = 1 + r.below(4);
  for (let s = 0; s < steps; s++) {
    const at = r.below(data.length + 1);
    switch (r.below(7)) {
      case 0:
        if (data.length) data[r.below(data.length)] ^= 1 << r.below(8);
        break;
      case 1:
        if (data.length) data[r.below(data.length)] = r.pick(interesting);
        break;
      case 2: {
        // A 32-bit field (lengths, counts, link types) set to an edge value.
        const v = r.pick([0, 1, 0xffffffff, 0x7fffffff, 0x80000000, data.length, 65536, 12, 28]);
        const p = (r.below(Math.max(1, data.length >> 2)) << 2) >>> 0;
        for (let i = 0; i < 4 && p + i < data.length; i++) data[p + i] = (v >>> (8 * i)) & 0xff;
        break;
      }
      case 3:
        data.splice(at, 0, ...Array.from({ length: 1 + r.below(16) }, () => r.below(256)));
        break;
      case 4:
        data.splice(at, 1 + r.below(16));
        break;
      case 5:
        data.length = r.below(data.length + 1);
        break;
      default: {
        const other = r.pick(seeds);
        const from = r.below(other.length);
        data.splice(at, 0, ...other.slice(from, from + 1 + r.below(64)));
      }
    }
  }
  return Uint8Array.from(data);
}

describe('capture files', () => {
  const seeds = captureSeeds();
  test('every seed reads back', () => {
    expect(seeds.length).toBeGreaterThan(10);
    for (const seed of seeds)
      expect(readPcap(seed.slice().buffer, false).length).toBeGreaterThan(0);
  });

  test(`${RUNS} mutated captures are read or rejected on purpose (seed ${SEED})`, () => {
    const r = random(SEED ^ 0x5eed);
    const failures: string[] = [];
    let read = 0,
      rejected = 0;
    for (let n = 0; n < RUNS; n++) {
      const input = mutateBytes(r.pick(seeds), r, seeds);
      const zigbee = r.next() < 0.5;
      try {
        const frames = readPcap(input.slice().buffer, zigbee);
        for (const frame of frames) {
          if (frame.bytes.length > input.length) throw new TypeError('frame longer than the file');
          if (!Number.isFinite(frame.time)) throw new TypeError('frame time not finite');
        }
        ++read;
      } catch (error) {
        if (unexpected(error))
          failures.push(
            `${(error as Error)?.name}: ${(error as Error)?.message} (zigbee ${zigbee})\n  ${Buffer.from(input).toString('hex').slice(0, 400)}`,
          );
        else ++rejected;
      }
    }
    // One example per distinct error.
    const distinct = [...new Map(failures.map((f) => [f.split('\n')[0], f])).values()];
    expect(distinct, distinct.join('\n\n')).toEqual([]);
    expect(read).toBeGreaterThan(RUNS / 20);
    expect(rejected).toBeGreaterThan(RUNS / 20);
  });
});
