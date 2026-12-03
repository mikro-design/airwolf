import { afterEach, expect, test } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createDissector, validateVendors } = require('../electron/dissector.cjs');
const workers: ReturnType<typeof createDissector>[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.close();
});

test('vendor names come from the tables the native decoder carries', async () => {
  const worker = createDissector();
  workers.push(worker);
  const names = await worker.vendors([
    'm:acbc32000001', // Apple MAC prefix
    'b:004c', // Apple's Bluetooth company identifier
    'b:0006', // Microsoft
    'm:020000000001', // locally administered: no registry entry
    'not-a-key',
    'm:ACBC32000001', // upper case is not a key
  ]);
  expect(names).toEqual({
    'm:acbc32000001': 'Apple, Inc.',
    'b:004c': 'Apple, Inc.',
    'b:0006': 'Microsoft',
  });
  // The same worker keeps answering, one request at a time.
  const [a, b] = await Promise.all([worker.vendors(['b:004c']), worker.vendors(['b:0006'])]);
  expect(a).toEqual({ 'b:004c': 'Apple, Inc.' });
  expect(b).toEqual({ 'b:0006': 'Microsoft' });
  expect(await worker.vendors([])).toEqual({});
});

test('a vendor answer may only name keys that were asked', () => {
  expect(() => validateVendors({ vendors: { 'b:004c': 'x', 'b:0006': 'y' } }, ['b:004c'])).toThrow(
    'Invalid vendor response',
  );
  expect(() => validateVendors({ vendors: [] }, [])).toThrow('Invalid vendor response');
  expect(validateVendors({ vendors: { 'b:004c': 'A\u0001B ' } }, ['b:004c'])).toEqual({
    'b:004c': 'A B',
  });
});
