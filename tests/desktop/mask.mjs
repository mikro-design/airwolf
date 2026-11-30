// Frequency-mask trigger in the actual Electron app. The production native
// receiver runs on a fake HackRF that plays three Zigbee bursts in silence.
// The mask is armed from the spectrum's Mask trigger controls. Each burst must
// become an IQ take that is the fixture byte for byte, and replaying a take
// in the app must decode the Zigbee frame. Disarming stops new takes.
import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './window.mjs';

const directory = mkdtempSync(path.join(tmpdir(), 'awmask-'));
const profile = path.join(directory, 'p');
const binary = (name) =>
  ['native/build', 'native/build/Release', 'native/build/bin']
    .map((d) => path.resolve(d, name + (process.platform === 'win32' ? '.exe' : '')))
    .find(existsSync);
const worker = binary('airwolf-follow-transport-tests');
assert.ok(worker, 'Build the native fake transport before running desktop tests');
const expected = JSON.parse(
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
    'native/tests/reception_fixtures.py',
    directory,
    binary(path.join('lte', 'airwolf-lte-fixture')) ?? '',
  ]).toString(),
).zigbee;
// Three bursts 150 ms apart in silence, from 100 ms into the fixture.
const RATE = 8e6;
const one = readFileSync(path.join(directory, 'zigbee.iq'));
const lead = 0.1 * RATE * 2,
  spacing = 0.15 * RATE * 2;
const fixture = Buffer.alloc(lead + 3 * spacing + 0.2 * RATE * 2);
for (let k = 0; k < 3; k++) one.copy(fixture, lead + k * spacing);
writeFileSync(path.join(directory, 'bursts.iq'), fixture);
const FIXTURE_START = 20000 * 8; // the fake places a fixture 20 ms in

const app = await electron.launch({
  args: [
    '.',
    `--user-data-dir=${profile}`,
    ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
  ],
  env: {
    ...process.env,
    AIRWOLF_TEST_HEADLESS: '1',
    AIRWOLF_RADIO_PATH: worker,
    AIRWOLF_FAKE_IQ_FILE: path.join(directory, 'bursts.iq'),
  },
});
try {
  const page = await openWorkspace(app);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByLabel('Input source').selectOption('live');
  await page.getByRole('button', { name: 'Zigbee', exact: true }).click();
  await page.getByLabel('Sample rate', { exact: true }).selectOption('8');

  // Set the mask before starting: a flat -30 dBFS limit, 20 ms before and
  // 30 ms after each crossing.
  await page.getByRole('button', { name: 'Mask trigger', exact: true }).click();
  const group = page.getByRole('group', { name: 'Mask trigger' });
  await group.getByLabel('Mask level dBFS').fill('-30');
  await group.getByLabel('Mask pre-trigger ms').fill('20');
  await group.getByLabel('Mask post-trigger ms').fill('30');
  await group.getByRole('button', { name: 'Arm mask' }).click();
  const status = page.getByRole('status', { name: 'Mask trigger status' });
  await expect(status).toHaveText('Mask armed · 0 takes');
  // The setting fields are fixed while armed.
  await expect(group.getByLabel('Mask level dBFS')).toBeDisabled();

  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect(status).toHaveText('Mask armed · 3 takes', { timeout: 20000 });

  const state = await page.evaluate(() => window.iq.list());
  const takes = state.captures.filter((c) => c.reason === 'mask').reverse();
  assert.equal(takes.length, 3);
  assert.equal(state.maskError, undefined);
  for (const [k, summary] of takes.entries()) {
    assert.match(summary.name, /^Mask trigger · 24\d\d\.\d{3} MHz · /);
    // Byte for byte the fixture around burst k: the take's absolute first
    // sample is where in the fixture it starts.
    const file = path.join(profile, 'iq-captures', summary.id, 'samples.iq');
    const bytes = readFileSync(file);
    const offset = 2 * (summary.firstSample - FIXTURE_START);
    assert.ok(offset >= 0, `take ${k} starts before the fixture`);
    assert.ok(bytes.equals(fixture.subarray(offset, offset + bytes.length)), `take ${k} bytes`);
    const burst = lead + k * spacing;
    assert.ok(offset <= burst - 2 * 0.02 * RATE + 4096, `take ${k}: 20 ms before the burst`);
    assert.ok(offset + bytes.length >= burst + one.length, `take ${k}: holds the whole burst`);
    // Replay of the take alone, in the app, decodes the frame.
    const replay = await page.evaluate(
      ({ id, samples }) => window.iq.decode(id, 0, samples),
      summary,
    );
    assert.deepEqual(
      replay.packets.map((p) => Buffer.from(p.bytes).toString('hex')),
      [expected],
      `take ${k} replay`,
    );
    assert.equal(replay.packets[0].integrity, 'valid');
  }

  // Disarm: the receiver restarts without the mask and replays the fixture;
  // no further takes appear.
  await group.getByRole('button', { name: 'Disarm mask' }).click();
  await expect(status).toBeHidden();
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => window.iq.list());
  assert.equal(after.captures.filter((c) => c.reason === 'mask').length, 3);
  await page.getByRole('button', { name: 'Stop receiver', exact: true }).click();
  assert.deepEqual(errors, []);
  console.log('Mask trigger: 3 Zigbee bursts → 3 exact IQ takes, each replays to the frame');
} finally {
  await app.close();
  rmSync(directory, { recursive: true, force: true });
}
