// Data tee in the actual Electron app: turn it on in the UI, receive Zigbee
// from the production native receiver on a fake HackRF, and read the packets
// both from the raw socket and through the MCP server, started the way the
// app tells users to start it (the app's own runtime as Node). The setting
// survives a restart; turning it off removes the socket.
import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './window.mjs';

// Unix socket paths are limited to about 104 bytes: keep the profile short.
const directory = mkdtempSync(path.join(tmpdir(), 'awtee-'));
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
const COPIES = 40;
const gap = Buffer.alloc(80000); // 5 ms of silence between packets at 8 MS/s
writeFileSync(
  path.join(directory, 'some.iq'),
  Buffer.concat(Array.from({ length: COPIES }, () => [one, gap]).flat()),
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

function lines(stream, into) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      into.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
}
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

try {
  let socketPath, mcpCommand;
  let app = await launch();
  try {
    const page = await openWorkspace(app);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.getByRole('button', { name: /^Data tee/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Data tee' });
    await dialog.getByRole('checkbox', { name: 'Data tee' }).click();
    await expect(dialog.getByText(/^· on · 0 clients connected/)).toBeVisible();
    socketPath = await dialog.getByLabel('Tee socket').innerText();
    mcpCommand = await dialog.getByLabel('MCP command').innerText();
    // A socket file on macOS and Linux; on Windows a named pipe, which the
    // connection below reaches (a stat on a pipe is not reliable there).
    if (process.platform !== 'win32') {
      assert.ok(existsSync(socketPath), `No socket at ${socketPath}`);
      assert.equal(statSync(socketPath).mode & 0o777, 0o600);
    }
    assert.match(mcpCommand, /^claude mcp add airwolf -e ELECTRON_RUN_AS_NODE=1 -- /);

    // A raw client subscribed to Zigbee packets and status.
    const events = [];
    const raw = net.connect(socketPath);
    lines(raw, events);
    raw.write(JSON.stringify({ subscribe: ['packet', 'status'], protocols: ['zigbee'] }) + '\n');
    await expect(dialog.getByText(/^· on · 1 client connected/)).toBeVisible();

    // The MCP server, started as the dialog says: the app's runtime as Node.
    const { command, args } = (await page.evaluate(() => window.tee.state())).mcp;
    const mcp = spawn(command, [...args, '--socket', socketPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const replies = [];
    lines(mcp.stdout, replies);
    const call = async (id, name, args = {}) => {
      mcp.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }) + '\n',
      );
      await until(() => replies.some((r) => r.id === id), `MCP reply ${id}`);
      return replies.find((r) => r.id === id).result;
    };
    mcp.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      }) + '\n',
    );
    await until(() => replies.some((r) => r.id === 0), 'MCP initialize');
    let id = 1;
    await until(
      async () => (await call(id++, 'status')).structuredContent?.connected,
      'MCP connected',
    );
    await page.keyboard.press('Escape');

    await page.getByLabel('Input source').selectOption('live');
    await page.getByRole('button', { name: 'Zigbee', exact: true }).click();
    await page.getByLabel('Sample rate', { exact: true }).selectOption('8');
    await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
    await until(() => events.filter((e) => e.kind === 'packet').length >= 10, 'tee packets');
    const packets = events.filter((e) => e.kind === 'packet');
    assert.ok(packets.every((e) => e.source === 'live' && e.data.protocol === 'zigbee'));
    assert.ok(events.some((e) => e.kind === 'status' && e.data.state === 'streaming'));
    const recent = await until(
      async () =>
        (await call(id++, 'recent_packets', { protocol: 'zigbee', limit: 500 })).structuredContent
          ?.packets.length >= 10,
      'MCP packets',
    ).then(() => call(id++, 'recent_packets', { protocol: 'zigbee', limit: 500 }));
    const first = recent.structuredContent.packets[0];
    assert.equal(first.hex, Buffer.from(packets[0].data.bytes).toString('hex'));
    assert.equal(first.integrity, 'valid');
    // The agent's help sees the running receiver and the packets.
    const help = (await call(id++, 'help')).structuredContent;
    assert.match(help.next[0], /^The receiver is streaming/);
    assert.match(help.next[1], /live packets buffered .*protocols: zigbee/);
    await page.getByRole('button', { name: 'Stop receiver', exact: true }).click();
    // Once the receiver has stopped, MCP holds exactly what the socket got.
    await page.waitForTimeout(1000);
    const counted = events.filter((e) => e.kind === 'packet').length;
    let viaMcp = 0;
    await until(async () => {
      viaMcp = (await call(id++, 'recent_packets', { protocol: 'zigbee', limit: 500 }))
        .structuredContent.matched;
      return viaMcp === counted;
    }, `MCP to hold ${counted} packets`);
    assert.ok(counted >= COPIES * 0.9, `Only ${counted} of ${COPIES} packets teed`);
    console.log(
      `Data tee: ${counted} Zigbee packets on the socket and through MCP (${COPIES} sent)`,
    );
    mcp.stdin.end();
    raw.destroy();
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
  assert.ok(!existsSync(socketPath), 'Quitting removes the socket');

  // Remembered across a restart; off removes the socket and is remembered too.
  app = await launch();
  try {
    const page = await openWorkspace(app);
    await expect(page.getByRole('button', { name: /^Data tee/ })).toContainText('On');
    assert.ok(existsSync(socketPath), 'The tee is back on after a restart');
    await page.getByRole('button', { name: /^Data tee/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Data tee' });
    const teeSwitch = dialog.getByRole('checkbox', { name: 'Data tee' });
    await teeSwitch.click();
    // The tee's own row: the agent-control row also reads "· off" while
    // control is off, so a dialog-wide text match can find either row.
    await expect(teeSwitch).not.toBeChecked();
    await expect(
      dialog
        .locator('label.tee-switch')
        .filter({ has: page.getByRole('checkbox', { name: 'Data tee' }) })
        .getByText(/^· off$/),
    ).toBeVisible();
    await expect
      .poll(() => existsSync(socketPath), { message: 'Off removes the socket' })
      .toBe(false);
  } finally {
    await app.close();
  }
  app = await launch();
  try {
    const page = await openWorkspace(app);
    await expect(page.getByRole('button', { name: /^Data tee/ })).toContainText('Off');
    assert.ok(!existsSync(socketPath));
  } finally {
    await app.close();
  }
  console.log('Data tee: on/off remembered across restarts');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
