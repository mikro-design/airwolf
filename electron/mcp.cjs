#!/usr/bin/env node
// Airwolf MCP server: gives an MCP client (Claude Code, for one) read-only
// access to what a running Airwolf receives, through the app's data tee.
// Speaks MCP over stdio (newline-delimited JSON-RPC 2.0) and needs nothing
// but Node: run it with the app's own runtime,
//   ELECTRON_RUN_AS_NODE=1 /Applications/Airwolf.app/Contents/MacOS/Airwolf \
//     /Applications/Airwolf.app/Contents/Resources/app.asar/electron/mcp.cjs
// or with `node electron/mcp.cjs` from a checkout. --socket PATH (or
// AIRWOLF_TEE_SOCKET) overrides where the tee is looked for.
'use strict';
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const help = require('./mcp-help.cjs');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const RING = 5000;

function defaultSocket(platform = process.platform, home = os.homedir()) {
  if (platform === 'win32') return `\\\\.\\pipe\\airwolf-tee-${os.userInfo().username}`;
  const userData =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Airwolf')
      : path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Airwolf');
  return path.join(userData, 'tee', 'airwolf.sock');
}

const hex = (bytes) => Buffer.from(bytes ?? []).toString('hex');
// An address as typed (00:12:4B:…, 0x1234, aabbcc) matched against the frame
// bytes in either byte order: 802.15.4 and BLE carry addresses little-endian.
function addressPattern(text) {
  const clean = String(text)
    .toLowerCase()
    .replace(/^0x/, '')
    .replace(/[^0-9a-f]/g, '');
  if (clean.length < 4 || clean.length % 2) return null;
  const reversed = clean.match(/../g).reverse().join('');
  return [clean, reversed];
}

function createState() {
  return {
    connected: false,
    error: null,
    hello: null,
    status: null,
    packets: [],
    dropped: 0,
    spectrum: null,
    sweep: null,
    finding: null,
    iq: null,
    waiters: new Set(),
  };
}

/**
 * @param {any} entry
 * @param {{ protocol?: string, address?: string[], validOnly?: boolean, source?: string }} filter
 */
function matches(entry, { protocol, address, validOnly, source }) {
  const p = entry.data;
  if (protocol && p.protocol !== protocol) return false;
  if (source && entry.source !== source) return false;
  if (validOnly && p.integrity !== 'valid') return false;
  if (address) {
    const h = hex(p.bytes);
    if (!address.some((a) => h.includes(a))) return false;
  }
  return true;
}

function packetView(entry) {
  const { bytes, ...metadata } = entry.data;
  return {
    seq: entry.seq,
    time: entry.time,
    source: entry.source,
    ...(entry.take ? { take: entry.take } : {}),
    ...metadata,
    length: bytes?.length ?? 0,
    hex: hex(bytes),
  };
}

// Bins as [frequencyHz, dB]: a live spectrum's dBFS bins across its capture,
// or a sweep frame's peak-hold ranges (base64, dB = q/2 - 127.5, q = 0 not
// measured).
function binsOf(frame, source) {
  if (!frame) return [];
  if (source === 'sweep') {
    const out = [];
    for (const r of frame.ranges ?? []) {
      const q = Buffer.from(r.peak, 'base64');
      const step = (r.stopHz - r.startHz) / r.bins;
      for (let i = 0; i < q.length; i++)
        if (q[i]) out.push([r.startHz + (i + 0.5) * step, q[i] / 2 - 127.5]);
    }
    return out;
  }
  const bins = frame.bins;
  if (!Array.isArray(bins)) return [];
  const low = frame.centerFrequencyHz - frame.sampleRateHz / 2;
  const step = frame.sampleRateHz / bins.length;
  return bins.map((v, i) => [low + (i + 0.5) * step, v]);
}
// The strongest bins at least 6 dB above the median, at least three bins'
// width apart.
function peaks(frame, count, source = 'spectrum') {
  const bins = binsOf(frame, source);
  if (!bins.length) return null;
  const sorted = bins.map((b) => b[1]).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length / 2)];
  const width = bins.length > 1 ? Math.abs(bins[1][0] - bins[0][0]) : 0;
  const chosen = [];
  for (const [hz, db] of [...bins].sort((a, b) => b[1] - a[1])) {
    if (db < floor + 6 || chosen.length >= count) break;
    if (chosen.some((c) => Math.abs(c.frequencyHz - hz) < 3 * width)) continue;
    chosen.push({ frequencyHz: Math.round(hz), db: +db.toFixed(1) });
  }
  return {
    unit: source === 'sweep' ? 'dB (sweep peak hold)' : 'dBFS',
    lowHz: Math.round(bins[0][0] - width / 2),
    highHz: Math.round(bins.at(-1)[0] + width / 2),
    floor: +floor.toFixed(1),
    peaks: chosen,
  };
}

const TOOLS = [
  {
    name: 'help',
    description:
      'Start here. Without a topic: what Airwolf is doing right now and what to do next (including what to ask the person to do in the app). Topics explain each tool and every field.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: [...help.ORDER, 'all'],
          description:
            'overview, setup, packets (fields and filters), spectrum, discovery, iq (takes, mask triggers, export), troubleshooting, or all',
        },
      },
    },
  },
  {
    name: 'status',
    description:
      'Whether Airwolf is reachable, what the receiver is doing (state, message), and counts of what the tee has delivered.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'recent_packets',
    description:
      'Packets Airwolf decoded recently (live, or replayed from IQ), newest last: protocol, channel, frequency, integrity, PHY metadata and the frame bytes in hex.',
    inputSchema: {
      type: 'object',
      properties: {
        protocol: {
          type: 'string',
          description: 'e.g. ble, zigbee, 15p4, wifi, lte, nbiot, rfid, uwb',
        },
        address: {
          type: 'string',
          description: 'Bytes to find in the frame, either byte order (00:12:4B:…, 0x1234)',
        },
        since_seq: { type: 'integer', description: 'Only packets after this seq' },
        valid_only: { type: 'boolean', description: 'Only frames whose checksum passed' },
        source: { type: 'string', enum: ['live', 'replay'] },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 50 },
      },
    },
  },
  {
    name: 'wait_for_packets',
    description:
      'Wait until Airwolf decodes packets matching the filter (or the timeout passes) and return them.',
    inputSchema: {
      type: 'object',
      properties: {
        protocol: { type: 'string' },
        address: { type: 'string' },
        valid_only: { type: 'boolean' },
        count: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
        timeout_s: { type: 'number', minimum: 0.1, maximum: 120, default: 30 },
      },
    },
  },
  {
    name: 'spectrum_peaks',
    description:
      'The strongest signals in the latest live spectrum, or in the latest Explore/Discovery sweep frame, with the noise floor.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['spectrum', 'sweep'], default: 'spectrum' },
        count: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
      },
    },
  },
  {
    name: 'findings',
    description:
      'The latest Discovery report: emissions found by the sweep, likely uses, and what each decoder confirmed.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'devices',
    description:
      'Devices from the latest Discovery report: every transmitter heard in a valid frame (Wi-Fi APs and clients, BLE, Zigbee/802.15.4, LoRaWAN, LTE/NR cells, GPS, ESB), with name, vendor, role, channels, level and first/last seen. Filters narrow the list.',
    inputSchema: {
      type: 'object',
      properties: {
        protocol: {
          type: 'string',
          description: 'wifi, ble, zigbee, 15p4, lora, lte, nr, gps or esb',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive text in the address, name, vendor, role or details',
        },
        seen_within_s: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Only devices heard within this many seconds of the report',
        },
        changed: {
          type: 'boolean',
          description:
            'Only devices new or changed since the baseline the person kept (and list those gone)',
        },
        limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
      },
    },
  },
  {
    name: 'scan_report',
    description:
      'The latest Discovery scan as plain text in the manner of nmap: when and how it ran (profile, bands, gain), the tunings listened to, what it did not cover, then each device by protocol, and changes since the baseline. Good to show the person as is.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'device',
    description:
      'One device from the latest Discovery report by its key (from devices), with every detail and where each came from (decoded, lookup or inferred).',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
    },
  },
  {
    name: 'iq_takes',
    description: 'IQ recordings (takes) Airwolf holds, with their sample counts and settings.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'export_iq',
    description:
      'Export samples [first, end) of an IQ take as a SigMF file pair in Airwolf’s tee-exports folder; returns the path.',
    inputSchema: {
      type: 'object',
      properties: {
        take: { type: 'string' },
        first: { type: 'integer', minimum: 0 },
        end: { type: 'integer', minimum: 1 },
      },
      required: ['take', 'first', 'end'],
    },
  },
  {
    name: 'receiver_settings',
    description:
      'Current receiver settings (protocol, frequency, sample rate, gains, running, recording, mask) and whether radio control is allowed. Works without control.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_receiver',
    description:
      'Needs radio control (opt-in by the person). Choose the radio, protocol, frequency, sample rate, HackRF gains, ESB settings or a BLE connection, as the Airwolf controls do; a running receiver restarts with them. See help topic "control".',
    inputSchema: {
      type: 'object',
      properties: {
        protocol: {
          type: 'string',
          description:
            'Profile id, e.g. ble, zigbee, 15p4, wifi, lte, lora, esb (receiver_settings.protocols)',
        },
        frequency_mhz: { type: 'number', minimum: 1, maximum: 10000 },
        sample_rate_msps: { type: 'number', enum: [8, 10, 16, 20] },
        lna_db: { type: 'number', description: 'HackRF: 0-40 in steps of 8' },
        vga_db: { type: 'number', description: 'HackRF: 0-62 in steps of 2' },
        amp: { type: 'boolean', description: 'HackRF RF amplifier' },
        radio: {
          type: 'string',
          enum: ['hackrf', 'pluto'],
          description: 'Switch the input source (stops reception; then start_receiver)',
        },
        esb_rate: { type: 'string', enum: ['250k', '1m', '2m'], description: 'ESB data rate' },
        esb_address: {
          type: 'string',
          description: 'ESB address, 3-5 bytes of hex in on-air order; "" for any address',
        },
        esb_crc: {
          type: 'number',
          enum: [1, 2],
          description: 'ESB CRC bytes (1 needs an address)',
        },
        ble_access_address: {
          type: 'string',
          description:
            'BLE connection access address, 8 hex digits ("" to clear); with ble_crc_init',
        },
        ble_crc_init: {
          type: 'string',
          description: 'BLE connection CRC init, 6 hex digits ("" to clear)',
        },
      },
    },
  },
  {
    name: 'start_receiver',
    description: 'Needs radio control. Start live reception with the current settings.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'stop_receiver',
    description: 'Needs radio control. Stop live reception.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'record_iq',
    description:
      'Needs radio control. Record raw IQ for a number of seconds into a take (see iq_takes when it ends).',
    inputSchema: {
      type: 'object',
      properties: { seconds: { type: 'number', exclusiveMinimum: 0, maximum: 60 } },
      required: ['seconds'],
    },
  },
  {
    name: 'start_discovery',
    description:
      'Needs radio control. Show Discovery and start a scan with the settings in its view (bands, sweep time, confirmation). Live reception stops. Follow it with findings and devices.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          enum: ['quick', 'normal', 'thorough', 'watch'],
          description:
            'quick: short listens, fewer tunings, no GPS (misses more). normal: as the view is set. thorough: twice as long, 5 GHz Wi-Fi and 5G searches, then a second listen where devices were heard (minutes longer). watch: after one normal scan, keeps listening on the same tunings until stop_discovery. Default: the profile chosen in the view.',
        },
      },
    },
  },
  {
    name: 'stop_discovery',
    description: 'Needs radio control. Stop a running Discovery scan; its report so far is kept.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_mask',
    description:
      'Needs radio control. Arm a flat frequency-mask trigger: every spectrum window above level_dbfs records IQ around it into a take. {off: true} disarms.',
    inputSchema: {
      type: 'object',
      properties: {
        level_dbfs: { type: 'number', minimum: -200, maximum: 50 },
        low_mhz: { type: 'number', description: 'Default: bottom of the sampled band' },
        high_mhz: { type: 'number', description: 'Default: top of the sampled band' },
        pre_ms: { type: 'number', minimum: 0, maximum: 250, default: 20 },
        post_ms: { type: 'number', minimum: 0, maximum: 250, default: 80 },
        off: { type: 'boolean' },
      },
    },
  },
];

function createServer({ socketPath, write, connect = net.connect, retryMs = 2000 }) {
  const state = createState();
  let socket = null;
  let buffer = '';
  let requestId = 0;
  let closed = false;
  let retry = null;
  const pending = new Map();

  function onEvent(event) {
    switch (event.kind) {
      case 'hello':
        state.hello = event.data;
        state.status = event.data.status ?? state.status;
        break;
      case 'status':
        state.status = event.data;
        break;
      case 'packet': {
        const entry = {
          seq: event.seq,
          time: event.time,
          source: event.source,
          take: event.take,
          data: event.data,
        };
        state.packets.push(entry);
        if (state.packets.length > RING) state.packets.splice(0, state.packets.length - RING);
        for (const waiter of state.waiters) waiter(entry);
        break;
      }
      case 'dropped':
        state.dropped += event.packets;
        break;
      case 'spectrum':
      case 'sweep':
      case 'finding':
      case 'iq':
        state[event.kind] = event.data;
        break;
      case 'response': {
        const p = pending.get(event.id);
        if (!p) break;
        pending.delete(event.id);
        if (event.error) p.reject(new Error(event.error));
        else p.resolve(event.result);
        break;
      }
    }
  }

  function open() {
    if (closed || socket) return;
    const s = connect(socketPath);
    socket = s;
    s.setEncoding('utf8');
    s.on('connect', () => {
      state.connected = true;
      state.error = null;
      s.write(
        JSON.stringify({
          subscribe: ['status', 'packet', 'spectrum', 'sweep', 'finding', 'iq'],
          spectrumHz: 1,
        }) + '\n',
      );
    });
    s.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const text = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        try {
          onEvent(JSON.parse(text));
        } catch {
          /* A malformed line is skipped. */
        }
      }
    });
    s.on('error', (/** @type {NodeJS.ErrnoException} */ e) => {
      state.error =
        e.code === 'ENOENT' || e.code === 'ECONNREFUSED'
          ? 'Airwolf is not running, or its data tee is off. Ask the person to open Airwolf and turn on "Data tee" in its left sidebar (see the help tool)'
          : e.message;
    });
    s.on('close', () => {
      state.connected = false;
      socket = null;
      buffer = '';
      for (const p of pending.values()) p.reject(new Error('Airwolf disconnected'));
      pending.clear();
      if (!closed) retry = setTimeout(open, retryMs);
    });
  }

  function request(name, fields = {}) {
    if (!socket || !state.connected)
      return Promise.reject(new Error(state.error ?? 'Not connected to Airwolf'));
    const id = ++requestId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.write(JSON.stringify({ id, request: name, ...fields }) + '\n');
    });
  }

  function need() {
    if (!state.connected) throw new Error(state.error ?? 'Not connected to Airwolf');
  }
  function discoveryReport() {
    if (!state.finding)
      throw new Error(
        'No Discovery report yet: ask the person to run Discovery in Airwolf, or call start_discovery when radio control is allowed',
      );
    return state.finding;
  }

  async function call(name, args = {}) {
    switch (name) {
      case 'help': {
        const topic = args.topic;
        if (topic !== undefined && topic !== 'all' && !help.TOPICS[topic])
          throw new Error(`Unknown help topic. Topics: ${help.ORDER.join(', ')}, all`);
        // Whether the person allowed radio control (unknown for an older app).
        const control = state.connected
          ? await request('control', { action: 'state' }).then(
              (r) => r?.controlAllowed,
              () => undefined,
            )
          : undefined;
        return {
          next: help.diagnose(state, control),
          ...(topic === 'all'
            ? { guide: help.GUIDE }
            : topic
              ? { topic, text: help.TOPICS[topic] }
              : { overview: help.INSTRUCTIONS, topics: help.ORDER }),
        };
      }
      case 'status':
        return {
          connected: state.connected,
          socket: socketPath,
          ...(state.error && !state.connected ? { error: state.error } : {}),
          app: state.hello && { name: state.hello.app, version: state.hello.version },
          receiver: state.status,
          packetsBuffered: state.packets.length,
          lastPacketSeq: state.packets.at(-1)?.seq ?? null,
          packetsDroppedByTee: state.dropped,
          spectrum: state.spectrum
            ? {
                centerFrequencyHz: state.spectrum.centerFrequencyHz,
                sampleRateHz: state.spectrum.sampleRateHz,
              }
            : null,
        };
      case 'recent_packets': {
        need();
        const address = args.address ? addressPattern(args.address) : null;
        if (args.address && !address) throw new Error('address must be whole bytes in hex');
        const filter = {
          protocol: args.protocol,
          address,
          validOnly: args.valid_only,
          source: args.source,
        };
        const limit = Math.min(500, Math.max(1, args.limit ?? 50));
        const since = args.since_seq ?? -Infinity;
        const found = state.packets.filter((e) => e.seq > since && matches(e, filter));
        return { packets: found.slice(-limit).map(packetView), matched: found.length };
      }
      case 'wait_for_packets': {
        need();
        const address = args.address ? addressPattern(args.address) : null;
        if (args.address && !address) throw new Error('address must be whole bytes in hex');
        const filter = { protocol: args.protocol, address, validOnly: args.valid_only };
        const count = Math.min(100, Math.max(1, args.count ?? 1));
        const timeout = Math.min(120, Math.max(0.1, args.timeout_s ?? 30)) * 1000;
        const got = [];
        await new Promise((resolve) => {
          const waiter = (entry) => {
            if (!matches(entry, filter)) return;
            got.push(entry);
            if (got.length >= count) done();
          };
          const timer = setTimeout(() => done(), timeout);
          function done() {
            clearTimeout(timer);
            state.waiters.delete(waiter);
            resolve();
          }
          state.waiters.add(waiter);
        });
        return { packets: got.map(packetView), timedOut: got.length < count };
      }
      case 'spectrum_peaks': {
        need();
        const source = args.source === 'sweep' ? 'sweep' : 'spectrum';
        const result = peaks(state[source], Math.min(50, Math.max(1, args.count ?? 10)), source);
        if (!result)
          throw new Error(
            source === 'sweep'
              ? 'No sweep frame yet: run Explore or Discovery'
              : 'No spectrum yet: the receiver is not running. Ask the person to press "Start receiver" in Airwolf',
          );
        return result;
      }
      case 'findings':
        need();
        if (!state.finding)
          throw new Error('No Discovery report yet: ask the person to run Discovery in Airwolf');
        return state.finding;
      case 'devices': {
        need();
        const report = discoveryReport();
        const query = typeof args.query === 'string' ? args.query.toLowerCase() : '';
        const at = Date.parse(report.recordedAt);
        const within = Number(args.seen_within_s);
        const limit = Math.min(1000, Math.max(1, Math.floor(Number(args.limit) || 100)));
        const all = Array.isArray(report.devices) ? report.devices : [];
        const since = report.sinceBaseline;
        const change = new Map([
          ...(since?.newDevices ?? []).map((d) => [d.key, 'new']),
          ...(since?.changedDevices ?? []).map((d) => [d.key, 'changed']),
        ]);
        const matching = all.filter(
          (d) =>
            (!args.changed || change.has(d.key)) &&
            (!args.protocol || d.protocol === args.protocol) &&
            (!query ||
              [
                d.address,
                d.name,
                d.vendor?.name,
                d.role,
                ...Object.values(d.details ?? {}).map((v) => v?.value),
              ]
                .filter((t) => typeof t === 'string')
                .some((t) => t.toLowerCase().includes(query))) &&
            (!(within > 0) || !(at - Date.parse(d.lastSeen) > within * 1000)),
        );
        return {
          phase: report.phase,
          recordedAt: report.recordedAt,
          total: all.length,
          matching: matching.length,
          devices: matching.slice(0, limit).map((d) => ({
            key: d.key,
            protocol: d.protocol,
            address: d.address,
            name: d.name,
            vendor: d.vendor?.name ?? null,
            role: d.role,
            channels: d.channels,
            level: d.level,
            lastSeen: d.lastSeen,
            frames: d.frames,
            ...(change.has(d.key) ? { sinceBaseline: change.get(d.key) } : {}),
          })),
          ...(since
            ? {
                baseline: {
                  recordedAt: since.baselineRecordedAt,
                  devicesCompared: since.devicesCompared,
                  changed: since.changedDevices,
                  gone: since.goneDevices,
                },
              }
            : args.changed
              ? { note: 'No baseline is kept: nothing to compare with.' }
              : {}),
          ...(report.phase === 'sweeping' || report.phase === 'verifying'
            ? { note: 'The scan is still running; devices are added as they are heard.' }
            : {}),
        };
      }
      case 'scan_report': {
        need();
        const report = discoveryReport();
        if (typeof report.textReport !== 'string')
          throw new Error('This Airwolf version sends no text report; use devices and findings');
        return {
          phase: report.phase,
          recordedAt: report.recordedAt,
          text: report.textReport,
          ...(report.phase === 'sweeping' || report.phase === 'verifying'
            ? { note: 'The scan is still running; this is the report so far.' }
            : {}),
        };
      }
      case 'device': {
        need();
        const report = discoveryReport();
        const found = (report.devices ?? []).find((d) => d.key === args.key);
        if (!found) throw new Error(`No device ${String(args.key)} in the latest Discovery report`);
        return found;
      }
      case 'iq_takes':
        return { takes: await request('iq_takes') };
      case 'export_iq':
        return await request('iq_export', { take: args.take, first: args.first, end: args.end });
      case 'receiver_settings':
        return await request('control', { action: 'state' });
      case 'set_receiver':
      case 'start_receiver':
      case 'stop_receiver':
      case 'record_iq':
      case 'set_mask':
      case 'start_discovery':
      case 'stop_discovery':
        return await request('control', { action: name, args });
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  }

  async function handle(message) {
    const { id, method, params } = message;
    const reply = (result) => id !== undefined && write({ jsonrpc: '2.0', id, result });
    const fail = (code, text) =>
      id !== undefined && write({ jsonrpc: '2.0', id, error: { code, message: text } });
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'airwolf', version: '1.3.0' },
          instructions: help.INSTRUCTIONS,
        });
      }
      case 'resources/list':
        return reply({
          resources: [
            {
              uri: 'airwolf://help',
              name: 'Airwolf agent guide',
              description:
                'How to use the Airwolf tools, what every field means, and troubleshooting',
              mimeType: 'text/markdown',
            },
          ],
        });
      case 'resources/read':
        if (params?.uri !== 'airwolf://help')
          return fail(-32002, `Resource not found: ${params?.uri}`);
        return reply({
          contents: [{ uri: 'airwolf://help', mimeType: 'text/markdown', text: help.GUIDE }],
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS });
      case 'tools/call':
        try {
          const result = await call(params?.name, params?.arguments ?? {});
          return reply({
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          });
        } catch (e) {
          return reply({ content: [{ type: 'text', text: e.message }], isError: true });
        }
      default:
        if (method?.startsWith('notifications/')) return;
        return fail(-32601, `Method not found: ${method}`);
    }
  }

  function close() {
    closed = true;
    clearTimeout(retry);
    socket?.destroy();
  }

  open();
  return { handle, close, state, call };
}

function main() {
  const index = process.argv.indexOf('--socket');
  const socketPath =
    (index > 0 && process.argv[index + 1]) || process.env.AIRWOLF_TEE_SOCKET || defaultSocket();
  const server = createServer({
    socketPath,
    write: (message) => process.stdout.write(JSON.stringify(message) + '\n'),
  });
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const text = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!text) continue;
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          }) + '\n',
        );
        continue;
      }
      void server.handle(message);
    }
  });
  process.stdin.on('end', () => {
    server.close();
    process.exit(0);
  });
}

if (require.main === module) main();
module.exports = { createServer, defaultSocket, addressPattern, peaks, TOOLS };
