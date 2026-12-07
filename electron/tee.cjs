// Data tee: a local socket that streams what the receiver produces to other
// programs (scripts, the Airwolf MCP server) while the app runs. Clients
// subscribe to events and may list or export IQ takes; radio control
// requests are refused unless the person allowed them (tee-control.cjs).
//
// Wire format: one JSON object per line, both ways.
//   server → client  {v, seq, time, kind, ...}   kinds: hello, status, packet,
//                    spectrum, sweep, finding, iq, dropped, response
//   client → server  {subscribe: [kinds], protocols: [..] | null, spectrumHz}
//                    {id, request: 'iq_takes' | 'iq_export' | 'control', ...}
// A client that cannot keep up loses packets (reported by a `dropped` event)
// and receives only the latest spectrum or sweep; it never slows the receiver.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const VERSION = 1;
const KINDS = ['status', 'packet', 'spectrum', 'sweep', 'finding', 'iq'];
const DEFAULT_KINDS = ['status', 'packet', 'finding', 'iq'];
const LATEST_ONLY = new Set(['spectrum', 'sweep']);
const MAX_CLIENTS = 8;
const MAX_LINE = 64 * 1024;
// Queued output per client: above SOFT, packets are dropped and spectra
// skipped; above HARD the client is disconnected as stuck.
const SOFT = 1 << 20;
const HARD = 8 << 20;

function teeSocketPath(userData, platform = process.platform) {
  if (platform === 'win32') return `\\\\.\\pipe\\airwolf-tee-${os.userInfo().username}`;
  return path.join(userData, 'tee', 'airwolf.sock');
}

function createTee({
  socketPath,
  requests = {},
  emit = (_state) => {},
  info = () => ({}),
  details = {},
}) {
  let server = null;
  let seq = 0;
  let lastStatus = null;
  let error = null;
  const clients = new Set();
  const state = () => ({
    ...details,
    enabled: Boolean(server),
    path: socketPath,
    clients: clients.size,
    error,
  });
  const changed = () => emit(state());

  function line(kind, fields) {
    return (
      JSON.stringify({ v: VERSION, seq: ++seq, time: Date.now() / 1000, kind, ...fields }) + '\n'
    );
  }
  function write(client, text) {
    if (client.socket.destroyed) return;
    if (client.socket.writableLength > HARD) {
      client.socket.destroy();
      return;
    }
    client.socket.write(text);
  }
  function flushLatest(client) {
    for (const [kind, pending] of client.latest) {
      if (client.socket.writableLength > SOFT / 2) return;
      const interval = 1000 / client.spectrumHz;
      const now = Date.now();
      if (now - (client.sent.get(kind) ?? 0) < interval) continue;
      client.latest.delete(kind);
      client.sent.set(kind, now);
      write(client, pending);
    }
  }
  function deliver(client, kind, text, protocol) {
    if (!client.kinds.has(kind)) return;
    if (kind === 'packet' && client.protocols && !client.protocols.has(protocol)) return;
    if (LATEST_ONLY.has(kind)) {
      client.latest.set(kind, text);
      flushLatest(client);
      return;
    }
    if (kind === 'packet' && client.socket.writableLength > SOFT) {
      client.dropped++;
      return;
    }
    reportDropped(client);
    write(client, text);
  }
  // Sent before the next packet, or as soon as the backlog drains, so a
  // client learns of a loss even when nothing follows it.
  function reportDropped(client) {
    if (!client.dropped) return;
    write(client, line('dropped', { packets: client.dropped }));
    client.dropped = 0;
  }

  function publish(kind, data, extra = {}) {
    if (!KINDS.includes(kind)) throw new Error(`Unknown tee event ${kind}`);
    if (kind === 'status') lastStatus = data;
    // Serialize only what some client wants: spectrum frames arrive many
    // times a second and most clients never ask for them.
    let wanted = false;
    for (const client of clients) wanted ||= client.kinds.has(kind);
    if (!wanted) return;
    const text = line(kind, { ...extra, data });
    for (const client of clients) deliver(client, kind, text, data?.protocol);
  }

  async function answer(client, message) {
    const { id, request } = message;
    const reply = (fields) => write(client, line('response', { id, ...fields }));
    const handler = Object.hasOwn(requests, request) ? requests[request] : null;
    if (!handler) return reply({ error: `Unknown request ${String(request).slice(0, 40)}` });
    try {
      reply({ result: await handler(message) });
    } catch (e) {
      reply({ error: e instanceof Error ? e.message : String(e) });
    }
  }

  function receive(client, message) {
    if (!message || typeof message !== 'object' || Array.isArray(message))
      throw new Error('Expected a JSON object');
    if (message.request !== undefined) {
      if (!['string', 'number'].includes(typeof message.id))
        throw new Error('A request needs an id');
      void answer(client, message);
      return;
    }
    if (message.subscribe !== undefined) {
      const kinds = message.subscribe;
      if (!Array.isArray(kinds) || kinds.some((k) => !KINDS.includes(k)))
        throw new Error(`subscribe takes a list of ${KINDS.join(', ')}`);
      client.kinds = new Set(kinds);
      for (const kind of client.latest.keys())
        if (!client.kinds.has(kind)) client.latest.delete(kind);
    }
    if (message.protocols !== undefined) {
      const p = message.protocols;
      if (
        p !== null &&
        (!Array.isArray(p) || p.some((x) => typeof x !== 'string' || x.length > 32))
      )
        throw new Error('protocols is a list of protocol names, or null for all');
      client.protocols = p === null ? null : new Set(p);
    }
    if (message.spectrumHz !== undefined) {
      const hz = message.spectrumHz;
      if (typeof hz !== 'number' || !(hz >= 0.1 && hz <= 10))
        throw new Error('spectrumHz is 0.1 to 10');
      client.spectrumHz = hz;
    }
  }

  function connect(socket) {
    if (clients.size >= MAX_CLIENTS) {
      socket.end(line('response', { id: null, error: 'Too many tee clients' }));
      return;
    }
    const client = {
      socket,
      kinds: new Set(DEFAULT_KINDS),
      protocols: null,
      spectrumHz: 1,
      latest: new Map(),
      sent: new Map(),
      dropped: 0,
    };
    clients.add(client);
    changed();
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > MAX_LINE && !buffer.includes('\n')) {
        socket.destroy();
        return;
      }
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const text = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!text) continue;
        try {
          receive(client, JSON.parse(text));
        } catch (e) {
          write(client, line('response', { id: null, error: e.message }));
        }
      }
    });
    socket.on('drain', () => {
      if (client.socket.writableLength <= SOFT) reportDropped(client);
      flushLatest(client);
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      clients.delete(client);
      changed();
    });
    write(
      client,
      line('hello', {
        data: {
          ...info(),
          kinds: KINDS,
          subscribed: [...client.kinds],
          requests: Object.keys(requests),
          status: lastStatus,
        },
      }),
    );
  }

  // A socket file left by a crash is removed; one another Airwolf is still
  // serving is not, and anything that is not a socket is never touched.
  async function claimPath() {
    if (process.platform === 'win32') return;
    await fs.promises.mkdir(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    await fs.promises.chmod(path.dirname(socketPath), 0o700);
    let stat;
    try {
      stat = await fs.promises.lstat(socketPath);
    } catch {
      return;
    }
    if (!stat.isSocket()) throw new Error(`${socketPath} exists and is not a socket`);
    const live = await new Promise((resolve) => {
      const probe = net.connect(socketPath);
      probe.once('connect', () => {
        probe.destroy();
        resolve(true);
      });
      probe.once('error', () => resolve(false));
    });
    if (live) throw new Error('Another Airwolf is already serving the data tee');
    await fs.promises.unlink(socketPath);
  }

  async function enable() {
    if (server) return state();
    try {
      await claimPath();
      const next = net.createServer(connect);
      await new Promise((resolve, reject) => {
        next.once('error', reject);
        next.listen(socketPath, () => {
          next.off('error', reject);
          resolve();
        });
      });
      if (process.platform !== 'win32') await fs.promises.chmod(socketPath, 0o600);
      next.on('error', () => {});
      server = next;
      error = null;
    } catch (e) {
      error = e.message;
    }
    changed();
    return state();
  }

  async function disable() {
    const closing = server;
    server = null;
    error = null;
    for (const client of clients) client.socket.destroy();
    clients.clear();
    if (closing) {
      await new Promise((resolve) => closing.close(() => resolve()));
      if (process.platform !== 'win32') await fs.promises.unlink(socketPath).catch(() => {});
    }
    changed();
    return state();
  }

  return { enable, disable, publish, state };
}

module.exports = { createTee, teeSocketPath, KINDS, SOFT, HARD };
