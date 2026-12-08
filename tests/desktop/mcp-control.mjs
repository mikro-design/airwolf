// Agent radio control in the actual Electron app: an MCP client (the server
// started as the app tells users to) is refused until the person allows
// control in the Data tee panel; then it chooses the protocol, starts the
// production native receiver on a fake HackRF, receives packets, records an
// IQ take and stops. Each change shows in the window. The switch survives a
// restart.
import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './window.mjs';

const directory = mkdtempSync(path.join(tmpdir(), 'awctl-'));
const profile = path.join(directory, 'p');
const binary = (name) =>
  ['native/build', 'native/build/Release', 'native/build/bin']
    .map((d) => path.resolve(d, name + (process.platform === 'win32' ? '.exe' : '')))
    .find(existsSync);
const worker = binary('airwolf-follow-transport-tests');
assert.ok(worker, 'Build the native fake transport before running desktop tests');
execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
  'native/tests/reception_fixtures.py',
  directory,
  binary(path.join('lte', 'airwolf-lte-fixture')) ?? '',
]);
const one = readFileSync(path.join(directory, 'zigbee.iq'));
writeFileSync(
  path.join(directory, 'some.iq'),
  Buffer.concat(Array.from({ length: 40 }, () => [one, Buffer.alloc(80000)]).flat()),
);
const launch = () =>
  electron.launch({
    args: [
      '.',
      `--user-data-dir=${profile}`,
      ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    ],
    env: {
      ...process.env,
      AIRWOLF_TEST_HEADLESS: '1',
      AIRWOLF_RADIO_PATH: worker,
      AIRWOLF_FAKE_IQ_FILE: path.join(directory, 'some.iq'),
    },
  });
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
function startMcp(command, args, socketPath) {
  const mcp = spawn(command, [...args, '--socket', socketPath], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = [];
  let buffer = '';
  mcp.stdout.setEncoding('utf8');
  mcp.stdout.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      replies.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  let id = 0;
  const rpc = async (method, params, ms) => {
    const mine = ++id;
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n');
    await until(() => replies.some((r) => r.id === mine), `MCP ${method}`, ms);
    return replies.find((r) => r.id === mine);
  };
  const tool = async (name, args = {}, ms) =>
    (await rpc('tools/call', { name, arguments: args }, ms)).result;
  return { mcp, rpc, tool };
}

try {
  let app = await launch();
  let socketPath;
  try {
    const page = await openWorkspace(app);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.getByRole('button', { name: /^Data tee/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Data tee' });
    await dialog.getByRole('checkbox', { name: 'Data tee' }).click();
    await expect(dialog.getByText(/^· on · 0 clients connected/)).toBeVisible();
    socketPath = await dialog.getByLabel('Tee socket').innerText();
    const allow = dialog.getByRole('checkbox', { name: 'Allow agents to control the radio' });
    await expect(allow).not.toBeChecked();

    const { command, args } = (await page.evaluate(() => window.tee.state())).mcp;
    const { mcp, rpc, tool } = startMcp(command, args, socketPath);
    await rpc('initialize', { protocolVersion: '2025-06-18' });
    await until(async () => (await tool('status')).structuredContent?.connected, 'MCP connected');

    // Off: settings are readable, nothing can be changed.
    const before = (await tool('receiver_settings')).structuredContent;
    assert.equal(before.controlAllowed, false);
    assert.equal(before.running, false);
    const refused = await tool('start_receiver');
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /Allow agents to control the radio/);
    assert.match((await tool('help')).structuredContent.next.join(' '), /Radio control is off/);

    // The person allows it.
    await allow.click();
    await expect(allow).toBeChecked();
    await page.keyboard.press('Escape');
    assert.equal((await tool('receiver_settings')).structuredContent.controlAllowed, true);

    const set = await tool('set_receiver', {
      protocol: 'zigbee',
      frequency_mhz: 2425,
      sample_rate_msps: 8,
    });
    assert.ok(!set.isError, set.content?.[0]?.text);
    await expect(page.getByText(/An agent set protocol zigbee, 2425 MHz, 8 MS\/s/)).toBeVisible();
    const started = await tool('start_receiver');
    assert.ok(!started.isError, started.content?.[0]?.text);
    await expect(page.getByRole('button', { name: 'Stop receiver', exact: true })).toBeVisible();
    const got = (
      await tool('wait_for_packets', { protocol: 'zigbee', count: 5, timeout_s: 20 }, 30000)
    ).structuredContent;
    assert.ok(got.packets.length >= 5, `Only ${got.packets.length} packets`);
    assert.ok(got.packets.every((p) => p.integrity === 'valid'));
    const running = (await tool('receiver_settings')).structuredContent;
    assert.equal(running.running, true);
    assert.equal(running.protocol, 'zigbee');
    assert.equal(running.frequencyMHz, 2425);

    // A bad argument is refused with the reason, and nothing changes.
    const bad = await tool('set_receiver', { lna_db: 30 });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /steps of 8/);

    const stopped = await tool('stop_receiver');
    assert.ok(!stopped.isError, stopped.content?.[0]?.text);
    await expect(page.getByRole('button', { name: 'Start receiver', exact: true })).toBeVisible();

    // An IQ take recorded by the agent appears in iq_takes.
    const takesBefore = (await tool('iq_takes')).structuredContent.takes.length;
    const record = await tool('record_iq', { seconds: 0.5 });
    assert.ok(!record.isError, record.content?.[0]?.text);
    await until(
      async () => (await tool('iq_takes')).structuredContent.takes.length > takesBefore,
      'the agent IQ take',
    );
    await until(
      async () => !(await tool('receiver_settings')).structuredContent.recording,
      'the take to end',
    );
    mcp.stdin.end();
    assert.deepEqual(errors, []);
    console.log(
      `MCP control: refused while off; allowed: set Zigbee, started, ${got.packets.length} valid packets, stopped, recorded an IQ take`,
    );
  } finally {
    await app.close();
  }

  // The switch is remembered.
  app = await launch();
  try {
    const page = await openWorkspace(app);
    await page.getByRole('button', { name: /^Data tee/ }).click();
    const allow = page
      .getByRole('dialog', { name: 'Data tee' })
      .getByRole('checkbox', { name: 'Allow agents to control the radio' });
    await expect(allow).toBeChecked();
    await allow.click();
    await expect(allow).not.toBeChecked();
  } finally {
    await app.close();
  }
  app = await launch();
  try {
    const page = await openWorkspace(app);
    await page.getByRole('button', { name: /^Data tee/ }).click();
    await expect(
      page
        .getByRole('dialog', { name: 'Data tee' })
        .getByRole('checkbox', { name: 'Allow agents to control the radio' }),
    ).not.toBeChecked();
  } finally {
    await app.close();
  }
  console.log('MCP control: switch remembered across restarts, both ways');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
