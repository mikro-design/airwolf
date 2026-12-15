// One lookup for every bundled native program: environment overrides win,
// and each decoder starts the program it always did.
import { afterEach, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { nativeBinary } = require('../electron/native-binary.cjs');
const radio = require('../electron/radio-arguments.cjs');
const iq = require('../electron/iq-observations.cjs');

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});
const base = (p: string) => path.basename(p).replace(/\.exe$/, '');

test('an override wins; otherwise the source build path, even if not built yet', () => {
  expect(nativeBinary('airwolf-radio', '/opt/x/radio')).toBe('/opt/x/radio');
  const built = nativeBinary('airwolf-does-not-exist');
  expect(built).toMatch(/native[/\\]build[/\\]bin[/\\]airwolf-does-not-exist(\.exe)?$/);
});

test('each decoder starts its own receiver and honours its override', () => {
  for (const key of [
    'AIRWOLF_RADIO_PATH',
    'AIRFRAME_RADIO_PATH',
    'AIRWOLF_GPS_RADIO_PATH',
    'AIRWOLF_LTE_RADIO_PATH',
    'AIRWOLF_LORA_RADIO_PATH',
    'AIRWOLF_IQ_PATH',
  ])
    delete process.env[key];
  expect(base(radio.executable('ble'))).toBe('airwolf-radio');
  expect(base(radio.executable(undefined))).toBe('airwolf-radio');
  expect(base(radio.executable('gps'))).toBe('airwolf-gps-radio');
  expect(base(radio.executable('lte'))).toBe('airwolf-lte-radio');
  expect(base(radio.executable('nr'))).toBe('airwolf-lte-radio');
  expect(base(radio.executable('nbiot'))).toBe('airwolf-lte-radio');
  expect(base(radio.executable('lora'))).toBe('airwolf-lora-radio');
  expect(base(iq.executable(''))).toBe('airwolf-iq');
  expect(base(iq.executable('nr'))).toBe('airwolf-lte-radio');
  expect(base(iq.executable('nbiot'))).toBe('airwolf-lte-radio');
  process.env.AIRFRAME_RADIO_PATH = '/old/radio';
  expect(radio.executable('zigbee')).toBe('/old/radio');
  process.env.AIRWOLF_RADIO_PATH = '/new/radio';
  expect(radio.executable('zigbee')).toBe('/new/radio');
  // A decoder with its own receiver ignores the general override.
  expect(base(radio.executable('lora'))).toBe('airwolf-lora-radio');
  process.env.AIRWOLF_LTE_RADIO_PATH = '/x/lte';
  expect(radio.executable('nr')).toBe('/x/lte');
  expect(iq.executable('lte')).toBe('/x/lte');
  process.env.AIRWOLF_IQ_PATH = '/x/iq';
  expect(iq.executable()).toBe('/x/iq');
});
