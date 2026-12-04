import { afterEach, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createTee, SOFT } = require('../electron/tee.cjs');
const { createServer, addressPattern, peaks } = require('../electron/mcp.cjs');
const { createControl } = require('../electron/tee-control.cjs');

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
function tempDir() {
  // Unix socket paths are limited to ~104 bytes; keep them short.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awt-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// Windows has no socket files: the app serves a named pipe there, so the
// tests do too, one per test.
let pipes = 0;
function testSocketPath() {
  if (process.platform === 'win32')
    return `\\\\.\\pipe\\airwolf-tee-test-${process.pid}-${++pipes}`;
  return path.join(tempDir(), 'tee', 'airwolf.sock');
}
async function startTee(options: Record<string, unknown> = {}) {
  const socketPath = testSocketPath();
  const states: any[] = [];
  const tee = createTee({ socketPath, emit: (s: any) => states.push(s), ...options });
  cleanup.push(() => tee.disable());
  const state = await tee.enable();
  expect(state.error).toBeNull();
  return { tee, socketPath, states };
}
function client(socketPath: string) {
  const socket = net.connect(socketPath);
  const events: any[] = [];
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      events.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  cleanup.push(() => socket.destroy());
  const send = (message: object) => socket.write(JSON.stringify(message) + '\n');
  const until = async (fn: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!fn()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { socket, events, send, until };
}
const packet = (protocol: string, bytes: number[], extra = {}) => ({
  version: 1,
  type: 'packet',
  synthetic: false,
  protocol,
  bytes,
  channel: 11,
  frequencyHz: 2405e6,
  integrity: 'valid',
  ...extra,
});

test('the tee socket is private and greets clients with the receiver state', async () => {
  const { tee, socketPath, states } = await startTee({
    info: () => ({ app: 'Airwolf', version: 'test' }),
  });
  if (process.platform !== 'win32') {
    expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(socketPath)).mode & 0o777).toBe(0o700);
  }
  tee.publish('status', { state: 'streaming', message: 'Live' });
  const c = client(socketPath);
  await c.until(() => c.events.length > 0);
  expect(c.events[0]).toMatchObject({
    v: 1,
    kind: 'hello',
    data: {
      app: 'Airwolf',
      subscribed: ['status', 'packet', 'finding', 'iq'],
      status: { state: 'streaming' },
    },
  });
  await c.until(() => states.at(-1)?.clients === 1);
});

test('clients get what they subscribe to: packets by protocol, spectrum at a set rate', async () => {
  const { tee, socketPath } = await startTee();
  const c = client(socketPath);
  await c.until(() => c.events.length === 1);
  tee.publish('packet', packet('zigbee', [1, 2, 3]), { source: 'live' });
  tee.publish('spectrum', { bins: [1] });
  await c.until(() => c.events.length === 2);
  expect(c.events[1]).toMatchObject({
    kind: 'packet',
    source: 'live',
    data: { protocol: 'zigbee' },
  });

  c.send({ subscribe: ['packet', 'spectrum'], protocols: ['ble'], spectrumHz: 10 });
  await new Promise((r) => setTimeout(r, 50));
  tee.publish('packet', packet('zigbee', [4]));
  tee.publish('packet', packet('ble', [5]));
  tee.publish('status', { state: 'idle' });
  // Spectrum is latest-only: a burst arrives as its newest frame.
  for (let i = 0; i < 5; i++) tee.publish('spectrum', { bins: [i] });
  await c.until(() => c.events.some((e) => e.kind === 'spectrum'));
  await new Promise((r) => setTimeout(r, 150));
  tee.publish('spectrum', { bins: [9] });
  await c.until(() => c.events.filter((e) => e.kind === 'spectrum').length === 2);
  const kinds = c.events.slice(2).map((e) => e.kind);
  expect(kinds.filter((k) => k === 'packet')).toHaveLength(1);
  expect(c.events.find((e) => e.kind === 'packet' && e.seq > c.events[1].seq).data.protocol).toBe(
    'ble',
  );
  expect(kinds).not.toContain('status');
  expect(c.events.filter((e) => e.kind === 'spectrum').map((e) => e.data.bins[0])).toEqual([0, 9]);
  // Sequence numbers rise across everything published, delivered or not.
  const seqs = c.events.map((e) => e.seq);
  expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);

  for (const bad of [
    { subscribe: ['nope'] },
    { subscribe: 'packet' },
    { protocols: [1] },
    { spectrumHz: 50 },
    [1],
    { request: 'iq_takes' },
  ])
    c.send(bad);
  c.socket.write('not json\n');
  await c.until(() => c.events.filter((e) => e.kind === 'response').length === 7);
  expect(c.events.filter((e) => e.kind === 'response').every((e) => e.error)).toBe(true);
});

test('requests reach only the handlers the app provides', async () => {
  const calls: any[] = [];
  const { socketPath } = await startTee({
    requests: {
      iq_takes: async () => [{ id: 'take-1' }],
      iq_export: async (m: any) => {
        calls.push(m);
        if (m.end <= m.first) throw new Error('Empty range');
        return { path: '/x/take-1.sigmf-meta' };
      },
    },
  });
  const c = client(socketPath);
  await c.until(() => c.events.length === 1);
  expect(c.events[0].data.requests).toEqual(['iq_takes', 'iq_export']);
  c.send({ id: 1, request: 'iq_takes' });
  c.send({ id: 2, request: 'iq_export', take: 'take-1', first: 0, end: 10 });
  c.send({ id: 3, request: 'iq_export', take: 'take-1', first: 10, end: 0 });
  c.send({ id: 4, request: 'toString' });
  c.send({ id: 5, request: 'start_radio' });
  await c.until(() => c.events.filter((e) => e.kind === 'response').length === 5);
  const byId = Object.fromEntries(c.events.filter((e) => e.id).map((e) => [e.id, e]));
  expect(byId[1].result).toEqual([{ id: 'take-1' }]);
  expect(byId[2].result).toEqual({ path: '/x/take-1.sigmf-meta' });
  expect(byId[3].error).toBe('Empty range');
  expect(byId[4].error).toMatch(/Unknown request/);
  expect(byId[5].error).toMatch(/Unknown request/);
  expect(calls).toHaveLength(2);
});

test('a client that stops reading loses packets, is told, and never blocks publishing', async () => {
  const { tee, socketPath } = await startTee();
  const c = client(socketPath);
  await c.until(() => c.events.length === 1);
  c.socket.pause();
  const big = Array(16384).fill(7);
  const started = Date.now();
  let published = 0;
  // Enough to pass the soft limit several times over, but not the hard one.
  while (published * 16384 * 2 < SOFT * 3) {
    tee.publish('packet', packet('wifi', big));
    published++;
  }
  expect(Date.now() - started).toBeLessThan(2000);
  c.socket.resume();
  // The loss is reported once the backlog drains, with nothing published after.
  await c.until(() => c.events.some((e) => e.kind === 'dropped'));
  const dropped = c.events.find((e) => e.kind === 'dropped').packets;
  await c.until(() => c.events.filter((e) => e.kind === 'packet').length === published - dropped);
  expect(dropped).toBeGreaterThan(0);
  tee.publish('packet', packet('wifi', [1]));
  await c.until(
    () => c.events.filter((e) => e.kind === 'packet').length === published - dropped + 1,
  );
});

// Socket files exist only on macOS and Linux.
test.skipIf(process.platform === 'win32')(
  'a stale socket file is replaced; a live one or a non-socket is left alone',
  async () => {
    const { socketPath } = await startTee();
    const second = createTee({ socketPath });
    expect((await second.enable()).error).toMatch(/already serving/);
    const dir = tempDir();
    const file = path.join(dir, 'tee', 'airwolf.sock');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'keep');
    const third = createTee({ socketPath: file });
    expect((await third.enable()).error).toMatch(/not a socket/);
    expect(fs.readFileSync(file, 'utf8')).toBe('keep');
    // A crashed instance's socket: bound, never closed.
    const stale = path.join(dir, 'stale.sock');
    const abandoned = net.createServer();
    await new Promise<void>((r) => abandoned.listen(stale, () => r()));
    abandoned.close();
    await new Promise((r) => setTimeout(r, 20));
    if (!fs.existsSync(stale)) {
      // Node removed it on close; recreate a dead socket file by hand.
      const s = net.createServer();
      await new Promise<void>((r) => s.listen(stale, () => r()));
      // Disconnect without unlinking.
      (s as any)._handle.close();
    }
    const fourth = createTee({ socketPath: stale });
    cleanup.push(() => fourth.disable());
    expect((await fourth.enable()).error).toBeNull();
  },
);

test('turning the tee off disconnects clients and removes the socket', async () => {
  const { tee, socketPath } = await startTee();
  const c = client(socketPath);
  await c.until(() => c.events.length === 1);
  const closed = new Promise((r) => c.socket.once('close', r));
  const state = await tee.disable();
  await closed;
  expect(state).toMatchObject({ enabled: false, clients: 0 });
  expect(fs.existsSync(socketPath)).toBe(false);
  tee.publish('packet', packet('ble', [1]));
});

async function mcpWith(socketPath: string) {
  const out: any[] = [];
  const server = createServer({ socketPath, write: (m: any) => out.push(m), retryMs: 50 });
  cleanup.push(() => server.close());
  let id = 0;
  const rpc = async (method: string, params?: object) => {
    const mine = ++id;
    await server.handle({ jsonrpc: '2.0', id: mine, method, params });
    return out.find((m) => m.id === mine);
  };
  const tool = async (name: string, args: object = {}) =>
    (await rpc('tools/call', { name, arguments: args })).result;
  return { server, rpc, tool, out };
}

test('MCP: tools read packets, spectrum, sweeps and findings from the tee', async () => {
  const { tee, socketPath } = await startTee({
    info: () => ({ app: 'Airwolf', version: 'test' }),
    requests: {
      iq_takes: async () => [{ id: 'take-1', samples: 100 }],
      iq_export: async (m: any) => ({ path: `/exports/${m.take}-${m.first}-${m.end}.sigmf-meta` }),
    },
  });
  const { server, rpc, tool } = await mcpWith(socketPath);
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  expect(init.result).toMatchObject({
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'airwolf' },
  });
  expect((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe(
    '2025-06-18',
  );
  await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const names = (await rpc('tools/list')).result.tools.map((t: any) => t.name);
  expect(names).toEqual([
    'help',
    'status',
    'recent_packets',
    'wait_for_packets',
    'spectrum_peaks',
    'findings',
    'devices',
    'scan_report',
    'device',
    'iq_takes',
    'export_iq',
    'receiver_settings',
    'set_receiver',
    'start_receiver',
    'stop_receiver',
    'record_iq',
    'start_discovery',
    'stop_discovery',
    'set_mask',
  ]);
  expect((await rpc('nope')).error.code).toBe(-32601);

  const until = async (fn: () => boolean) => {
    const end = Date.now() + 3000;
    while (!fn()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await until(() => server.state.connected && !!server.state.hello);
  // Let the subscription reach the tee before publishing.
  await new Promise((r) => setTimeout(r, 50));
  tee.publish('status', { state: 'streaming', message: 'Live' });
  // 802.15.4 source address 0x1234 is sent little-endian.
  tee.publish('packet', packet('zigbee', [0x41, 0x88, 0x34, 0x12]), { source: 'live' });
  tee.publish('packet', packet('ble', [0xaa, 0xbb], { integrity: 'invalid' }), { source: 'live' });
  tee.publish('packet', packet('uwb', [0x01, 0x02], { uwb: { code: 9 } }), {
    source: 'replay',
    take: 'take-1',
  });
  tee.publish('spectrum', {
    centerFrequencyHz: 2440e6,
    sampleRateHz: 8e6,
    bins: Array.from({ length: 8 }, (_, i) => (i === 6 ? -30 : -90)),
  });
  // Sweep: 2400–2480 MHz in 8 bins, one strong; dB = q/2 - 127.5.
  const q = Buffer.from([75, 75, 75, 175, 75, 75, 0, 75]);
  tee.publish('sweep', {
    ranges: [{ startHz: 2400e6, stopHz: 2480e6, bins: 8, peak: q.toString('base64'), mean: '' }],
  });
  tee.publish('finding', { phase: 'complete', emissions: [{ lowHz: 1 }] });
  await until(() => server.state.packets.length === 3 && !!server.state.sweep);

  const status = (await tool('status')).structuredContent;
  expect(status).toMatchObject({
    connected: true,
    app: { name: 'Airwolf', version: 'test' },
    receiver: { state: 'streaming' },
    packetsBuffered: 3,
  });
  const all = (await tool('recent_packets')).structuredContent;
  expect(all.packets.map((p: any) => p.protocol)).toEqual(['zigbee', 'ble', 'uwb']);
  expect(all.packets[0]).toMatchObject({ hex: '41883412', length: 4, source: 'live' });
  expect(all.packets[2]).toMatchObject({ source: 'replay', take: 'take-1', uwb: { code: 9 } });
  const byAddress = async (address: string) =>
    (await tool('recent_packets', { address })).structuredContent.packets.map(
      (p: any) => p.protocol,
    );
  expect(await byAddress('0x1234')).toEqual(['zigbee']);
  expect(await byAddress('34:12')).toEqual(['zigbee']);
  expect((await tool('recent_packets', { address: '1' })).isError).toBe(true);
  expect(
    (await tool('recent_packets', { valid_only: true })).structuredContent.packets.length,
  ).toBe(2);
  expect(
    (await tool('recent_packets', { source: 'replay' })).structuredContent.packets[0].protocol,
  ).toBe('uwb');
  const since = all.packets[0].seq;
  expect(
    (await tool('recent_packets', { since_seq: since, limit: 1 })).structuredContent,
  ).toMatchObject({ matched: 2, packets: [{ protocol: 'uwb' }] });

  const spectrum = (await tool('spectrum_peaks')).structuredContent;
  expect(spectrum).toMatchObject({
    unit: 'dBFS',
    lowHz: 2436e6,
    highHz: 2444e6,
    floor: -90,
    peaks: [{ frequencyHz: 2442.5e6, db: -30 }],
  });
  const sweep = (await tool('spectrum_peaks', { source: 'sweep' })).structuredContent;
  expect(sweep.peaks).toEqual([{ frequencyHz: 2435e6, db: -40 }]);
  expect(sweep.floor).toBe(-90);
  expect((await tool('findings')).structuredContent.phase).toBe('complete');

  // wait_for_packets returns only packets that arrive after the call.
  const waiting = tool('wait_for_packets', { protocol: 'ble', count: 2, timeout_s: 5 });
  setTimeout(() => {
    tee.publish('packet', packet('ble', [1]));
    tee.publish('packet', packet('zigbee', [2]));
    tee.publish('packet', packet('ble', [3]));
  }, 30);
  const waited = (await waiting).structuredContent;
  expect(waited.timedOut).toBe(false);
  expect(waited.packets.map((p: any) => p.hex)).toEqual(['01', '03']);
  const timeout = (await tool('wait_for_packets', { protocol: 'lte', timeout_s: 0.1 }))
    .structuredContent;
  expect(timeout).toEqual({ packets: [], timedOut: true });

  expect((await tool('iq_takes')).structuredContent).toEqual({
    takes: [{ id: 'take-1', samples: 100 }],
  });
  expect(
    (await tool('export_iq', { take: 'take-1', first: 10, end: 20 })).structuredContent,
  ).toEqual({ path: '/exports/take-1-10-20.sigmf-meta' });
});

test('MCP: devices and device read the Discovery inventory, with filters', async () => {
  const { tee, socketPath } = await startTee();
  const { server, tool } = await mcpWith(socketPath);
  const recordedAt = '2026-12-03T12:00:00.000Z';
  const device = (key: string, protocol: string, extra: object = {}) => ({
    key,
    protocol,
    address: key.split(':').slice(1).join(':'),
    role: 'advertiser',
    name: null,
    vendor: null,
    details: {},
    channels: [37],
    frequenciesMHz: [2402],
    level: null,
    firstSeen: recordedAt,
    lastSeen: recordedAt,
    frames: 1,
    links: [],
    ...extra,
  });
  const connected = Date.now() + 3000;
  while (!(server.state.connected && server.state.hello) && Date.now() < connected)
    await new Promise((r) => setTimeout(r, 20));
  // Let the subscription reach the tee before publishing.
  await new Promise((r) => setTimeout(r, 50));
  expect((await tool('devices')).isError).toBe(true);
  tee.publish('finding', {
    phase: 'verifying',
    recordedAt,
    devices: [
      device('ble:c4:12:34:56:78:9a', 'ble', {
        name: 'Tag',
        vendor: { name: 'Apple, Inc.', source: 'ble-company' },
      }),
      device('wifi-ap:24:a4:3c:01:02:03', 'wifi', {
        role: 'access point',
        details: { Security: { value: 'WPA3-Personal', source: 'decoded' } },
      }),
      device('ble:5a:00:00:00:00:01', 'ble', { lastSeen: '2026-12-03T11:00:00.000Z' }),
    ],
  });
  const until = async (fn: () => Promise<boolean>) => {
    const end = Date.now() + 3000;
    while (!(await fn())) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  await until(async () => !(await tool('devices')).isError);
  const all = (await tool('devices')).structuredContent;
  expect(all).toMatchObject({ phase: 'verifying', total: 3, matching: 3 });
  expect(all.note).toMatch(/still running/);
  expect((await tool('devices', { protocol: 'wifi' })).structuredContent.devices).toEqual([
    expect.objectContaining({ key: 'wifi-ap:24:a4:3c:01:02:03', role: 'access point' }),
  ]);
  // Text in the vendor or in a detail matches.
  expect((await tool('devices', { query: 'apple' })).structuredContent.matching).toBe(1);
  expect((await tool('devices', { query: 'wpa3' })).structuredContent.matching).toBe(1);
  expect((await tool('devices', { seen_within_s: 60 })).structuredContent.matching).toBe(2);
  expect((await tool('devices', { limit: 1 })).structuredContent.devices).toHaveLength(1);
  const one = (await tool('device', { key: 'wifi-ap:24:a4:3c:01:02:03' })).structuredContent;
  expect(one.details.Security).toEqual({ value: 'WPA3-Personal', source: 'decoded' });
  expect((await tool('device', { key: 'ble:none' })).isError).toBe(true);
  expect((await tool('scan_report')).isError).toBe(true);
  expect((await tool('devices', { changed: true })).structuredContent).toMatchObject({
    matching: 0,
    note: expect.stringMatching(/still running|No baseline/),
  });

  // With a baseline: new and changed devices are marked, gone ones listed.
  tee.publish('finding', {
    phase: 'complete',
    recordedAt,
    devices: [device('wifi-ap:24:a4:3c:01:02:03', 'wifi'), device('ble:00:1b:dc:00:00:02', 'ble')],
    sinceBaseline: {
      baselineRecordedAt: '2026-12-01T10:00:00.000Z',
      devicesCompared: true,
      newDevices: [{ key: 'ble:00:1b:dc:00:00:02', label: 'BLE advertiser 00:1b:dc:00:00:02' }],
      changedDevices: [
        {
          key: 'wifi-ap:24:a4:3c:01:02:03',
          label: 'Wi-Fi access point',
          changes: [{ trait: 'Security', was: 'WPA2-Personal', now: 'Open' }],
        },
      ],
      goneDevices: [{ key: 'ble:c4:12:34:56:78:9a', label: 'BLE advertiser “Tag”' }],
    },
  });
  await until(async () => (await tool('devices')).structuredContent.phase === 'complete');
  const changed = (await tool('devices', { changed: true })).structuredContent;
  expect(changed.matching).toBe(2);
  expect(changed.devices.map((d: any) => d.sinceBaseline).sort()).toEqual(['changed', 'new']);
  expect(changed.baseline.gone).toEqual([
    { key: 'ble:c4:12:34:56:78:9a', label: 'BLE advertiser “Tag”' },
  ]);
  tee.publish('finding', {
    phase: 'complete',
    recordedAt,
    devices: [],
    textReport: 'Airwolf Discovery report\n',
  });
  await until(async () => !(await tool('scan_report')).isError);
  expect((await tool('scan_report')).structuredContent).toEqual({
    phase: 'complete',
    recordedAt,
    text: 'Airwolf Discovery report\n',
  });
  expect(changed.baseline.changed[0].changes[0]).toEqual({
    trait: 'Security',
    was: 'WPA2-Personal',
    now: 'Open',
  });
});

test('MCP: says plainly when Airwolf is not reachable, and reconnects when it is', async () => {
  const socketPath = testSocketPath();
  const { server, tool } = await mcpWith(socketPath);
  await new Promise((r) => setTimeout(r, 30));
  const down = (await tool('status')).structuredContent;
  expect(down).toMatchObject({ connected: false, error: /not running|tee is off/ });
  const failed = await tool('recent_packets');
  expect(failed.isError).toBe(true);
  expect(failed.content[0].text).toMatch(/not running|tee is off/);
  const tee = createTee({ socketPath });
  cleanup.push(() => tee.disable());
  await tee.enable();
  const end = Date.now() + 3000;
  while (!server.state.connected && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  expect(server.state.connected).toBe(true);
});

test('MCP help: tells an agent what to do next, explains every tool, and is a resource', async () => {
  const socketPath = testSocketPath();
  const { server, rpc, tool } = await mcpWith(socketPath);
  const init = (await rpc('initialize', { protocolVersion: '2025-06-18' })).result;
  expect(init.capabilities).toEqual({ tools: {}, resources: {} });
  expect(init.instructions).toMatch(/READ-ONLY/);
  expect(init.instructions).toMatch(/help tool/);
  const tools = (await rpc('tools/list')).result.tools;
  expect(tools[0]).toMatchObject({
    name: 'help',
    description: expect.stringMatching(/^Start here/),
  });

  // Not reachable: the next step is for the person, in the app.
  await new Promise((r) => setTimeout(r, 30));
  const down = (await tool('help')).structuredContent;
  expect(down.next[0]).toMatch(/^Not connected: .*turn on "Data tee" in its left sidebar/);
  expect(down.next[0].match(/Data tee/g)).toHaveLength(2);
  expect(down.topics).toEqual([
    'overview',
    'setup',
    'packets',
    'spectrum',
    'discovery',
    'iq',
    'control',
    'troubleshooting',
  ]);

  // Connected, receiver idle; then streaming with packets.
  const tee = createTee({ socketPath });
  cleanup.push(() => tee.disable());
  await tee.enable();
  const end = Date.now() + 3000;
  while (!server.state.connected && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  tee.publish('status', { state: 'idle', message: 'Stopped' });
  await new Promise((r) => setTimeout(r, 50));
  expect((await tool('help')).structuredContent.next[0]).toMatch(/press "Start receiver"/);
  tee.publish('status', { state: 'streaming', message: 'Zigbee ch 15' });
  tee.publish('packet', packet('zigbee', [0x41, 0x88]), { source: 'live' });
  tee.publish('packet', packet('zigbee', [0x41, 0x89], { integrity: 'invalid' }), {
    source: 'live',
  });
  await new Promise((r) => setTimeout(r, 50));
  const live = (await tool('help')).structuredContent.next;
  expect(live[0]).toMatch(/streaming: "Zigbee ch 15"/);
  expect(live[1]).toMatch(/2 live packets buffered \(1 with valid checksums; protocols: zigbee\)/);

  // Topics, the whole guide, and the same guide as a resource.
  const packets = (await tool('help', { topic: 'packets' })).structuredContent;
  for (const field of ['seq', 'source', 'integrity', 'hex', 'since_seq', 'valid_only'])
    expect(packets.text).toContain(field);
  expect((await tool('help', { topic: 'iq' })).structuredContent.text).toMatch(/reason "mask"/);
  expect((await tool('help', { topic: 'nope' })).isError).toBe(true);
  const guide = (await tool('help', { topic: 'all' })).structuredContent.guide;
  expect(guide).toMatch(/## troubleshooting/);
  expect((await rpc('resources/list')).result.resources[0].uri).toBe('airwolf://help');
  const read = (await rpc('resources/read', { uri: 'airwolf://help' })).result;
  expect(read.contents[0].text).toBe(guide);
  expect((await rpc('resources/read', { uri: 'airwolf://x' })).error.code).toBe(-32002);
});

test('MCP helpers: address patterns and peak finding', () => {
  expect(addressPattern('00:12:4B:0')).toBeNull();
  expect(addressPattern('12')).toBeNull();
  expect(addressPattern('00:12:4B:01')).toEqual(['00124b01', '014b1200']);
  expect(addressPattern('0x1234')).toEqual(['1234', '3412']);
  expect(peaks({ centerFrequencyHz: 0, sampleRateHz: 4, bins: [-90, -90, -90, -90] }, 5)).toEqual(
    expect.objectContaining({ peaks: [] }),
  );
  expect(peaks(null, 5)).toBeNull();
});

test('MCP over stdio: the script answers initialize and tool calls', async () => {
  const { tee, socketPath } = await startTee({ info: () => ({ app: 'Airwolf', version: 'x' }) });
  tee.publish('status', { state: 'idle', message: 'Stopped' });
  const child = spawn(process.execPath, ['electron/mcp.cjs', '--socket', socketPath], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  cleanup.push(() => child.kill());
  const lines: any[] = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  const send = (m: object) => child.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  child.stdin.write('{broken\n');
  const end = Date.now() + 5000;
  let status: any;
  while (Date.now() < end) {
    lines.length = lines.filter((l) => l.id !== 2).length;
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'status' } });
    await new Promise((r) => setTimeout(r, 100));
    status = lines.find((l) => l.id === 2)?.result.structuredContent;
    if (status?.receiver) break;
  }
  expect(lines.find((l) => l.id === 1).result.protocolVersion).toBe('2025-03-26');
  expect(lines.find((l) => l.id === null && l.error?.code === -32700)).toBeTruthy();
  expect(status).toMatchObject({ connected: true, receiver: { state: 'idle' } });
  const exited = new Promise((r) => child.once('exit', r));
  child.stdin.end();
  expect(await exited).toBe(0);
});

test('teed packets carry the same checksum verdict Discovery computes', async () => {
  const { packetIntegrity, withIntegrity } = require('../electron/tee-integrity.cjs');
  const { surveyIntegrity } = await import('../src/lib/forensics');
  const { crc16, bleCrc } = await import('../src/lib/decoder');
  const { wifiCrc32 } = await import('../src/lib/wifi');
  const body = [0x41, 0x88, 0x01, 0x34, 0x12, 0xff, 0xff, 0x78, 0x56];
  const f16 = crc16(body);
  const z = [...body, f16 & 255, f16 >> 8];
  const w32 = wifiCrc32(body);
  const w = [...body, w32 & 255, (w32 >>> 8) & 255, (w32 >>> 16) & 255, w32 >>> 24];
  const adv = [0xd6, 0xbe, 0x89, 0x8e, 0x40, 0x06, 1, 2, 3, 4, 5, 6];
  const b = [...adv, ...bleCrc(adv.slice(4))];
  const flip = (x: number[]) => x.map((v, i) => (i === 5 ? v ^ 1 : v));
  const cases = [
    { protocol: 'zigbee', bytes: z },
    { protocol: '15p4', bytes: flip(z) },
    { protocol: 'uwb', bytes: z, uwb: { fcsBits: 16 } },
    { protocol: 'uwb', bytes: w, uwb: { fcsBits: 32 } },
    { protocol: 'uwb', bytes: flip(w), uwb: { fcsBits: 32 } },
    { protocol: 'wifi', bytes: w },
    { protocol: 'wifi', bytes: flip(w) },
    { protocol: 'ble', bytes: b, channel: 37 },
    { protocol: 'ble', bytes: flip(b), channel: 38 },
    { protocol: 'ble', bytes: b, channel: 5 },
    { protocol: 'lora', bytes: [1, 2, 3] },
    { protocol: 'lte', bytes: [1, 2, 3], integrity: 'valid' },
  ];
  const verdicts = cases.map((c) => packetIntegrity(c));
  expect(verdicts).toEqual(cases.map((c) => surveyIntegrity(c as any)));
  expect(verdicts).toEqual([
    'valid',
    'invalid',
    'valid',
    'valid',
    'invalid',
    'valid',
    'invalid',
    'valid',
    'invalid',
    'unchecked',
    'unchecked',
    'valid',
  ]);
  const original = { protocol: 'zigbee', bytes: z };
  expect(withIntegrity(original)).toEqual({ ...original, integrity: 'valid' });
  expect(original).not.toHaveProperty('integrity');
});

test('MCP control: refused until the person allows it, then reaches the window', async () => {
  // The real gate in front of a stand-in window that records what it was asked.
  const asked: any[] = [];
  const settings = { protocol: 'zigbee', frequencyMHz: 2425, running: false };
  const control = createControl({
    ready: () => true,
    send: (m: any) => {
      asked.push([m.action, m.args]);
      queueMicrotask(() =>
        control.settle(
          m.id,
          m.action === 'state'
            ? { result: { ...settings } }
            : m.action === 'start_receiver'
              ? { error: 'No radio is selected in Airwolf; ask the person to choose one' }
              : { result: { applied: m.args } },
        ),
      );
    },
  });
  const { socketPath } = await startTee({
    requests: { control: (m: any) => control.request(m) },
  });
  const { server, rpc, tool } = await mcpWith(socketPath);
  await rpc('initialize', { protocolVersion: '2025-06-18' });
  const end = Date.now() + 3000;
  while (!server.state.connected && Date.now() < end) await new Promise((r) => setTimeout(r, 10));

  expect((await tool('receiver_settings')).structuredContent).toEqual({
    ...settings,
    controlAllowed: false,
  });
  expect((await tool('help')).structuredContent.next.join(' ')).toMatch(/Radio control is off/);
  const off = await tool('set_receiver', { protocol: 'ble' });
  expect(off.isError).toBe(true);
  expect(off.content[0].text).toMatch(/Allow agents to control the radio/);
  expect(asked.filter(([a]) => a !== 'state')).toEqual([]);

  control.setAllowed(true);
  expect((await tool('help')).structuredContent.next.join(' ')).toMatch(/Radio control is allowed/);
  expect(
    (await tool('set_receiver', { protocol: 'ble', frequency_mhz: 2426 })).structuredContent,
  ).toEqual({ applied: { protocol: 'ble', frequency_mhz: 2426 } });
  const start = await tool('start_receiver');
  expect(start.isError).toBe(true);
  expect(start.content[0].text).toMatch(/No radio is selected/);
  await tool('set_mask', { level_dbfs: -40 });
  await tool('record_iq', { seconds: 2 });
  await tool('stop_receiver');
  expect(asked.filter(([a]) => a !== 'state')).toEqual([
    ['set_receiver', { protocol: 'ble', frequency_mhz: 2426 }],
    ['start_receiver', {}],
    ['set_mask', { level_dbfs: -40 }],
    ['record_iq', { seconds: 2 }],
    ['stop_receiver', {}],
  ]);
  const guide = (await tool('help', { topic: 'control' })).structuredContent.text;
  for (const name of ['set_receiver', 'start_receiver', 'record_iq', 'set_mask', 'controlAllowed'])
    expect(guide).toContain(name);
});
