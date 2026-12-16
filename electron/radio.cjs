// The native receiver process: start, stop, pause and frame IQ snapshots.
// Settings validation, command lines and event validation live in radio-*.cjs.
const iio = require('./iio.cjs');
const fsw = require('./fsw.cjs');
const { dsrcAllChannels } = require('./dsrc-context.cjs');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { validate, validateMask } = require('./radio-config.cjs');
const { validatePacket } = require('./radio-packet.cjs');
const events = require('./radio-events.cjs');
const { eventReader, validateMaskTrigger } = events;
const { executable, sweepArguments, receiverArguments } = require('./radio-arguments.cjs');

// HackRF boards the native receiver can open, by serial number.
function hackrfDevices(execFile) {
  return new Promise((resolve) =>
    execFile(
      executable(),
      ['--list'],
      { timeout: 5000, maxBuffer: 65536, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            available: false,
            details:
              error.code === 'ENOENT'
                ? 'Native receiver not built. Run npm run native:build with libhackrf installed.'
                : stderr.trim() || error.message,
          });
          return;
        }
        try {
          const event = JSON.parse(stdout.trim());
          if (
            event.version !== 1 ||
            event.type !== 'devices' ||
            typeof event.available !== 'boolean' ||
            typeof event.details !== 'string' ||
            !Array.isArray(event.serials) ||
            event.serials.some(
              (serial) =>
                typeof serial !== 'string' || (serial !== '' && !/^[0-9a-f]{1,32}$/i.test(serial)),
            )
          )
            throw new Error('Invalid native device response');
          const serials = event.serials
            .filter(Boolean)
            .map((serial) => serial.toLowerCase())
            .sort();
          const unreadable = event.serials.length - serials.length;
          resolve({
            available: event.available && serials.length > 0,
            details: unreadable
              ? `${unreadable} HackRF USB device(s) detected without readable serials. Check USB permissions/drivers and close other receivers.`
              : event.details,
            serials,
          });
        } catch (error) {
          resolve({ available: false, details: error.message });
        }
      },
    ),
  );
}
// The streaming status names what the receiver decodes at these settings.
function decoderDescription(config) {
  if (!config.decoder || config.decoder === 'none')
    return 'spectrum only; no decoder at this tuning';
  switch (config.decoder) {
    case 'enocean2':
      return 'EnOcean ERP2 FSK decoder · experimental';
    case 'enocean':
      return 'EnOcean ERP1 ASK decoder · experimental';
    case 'lte':
      return 'LTE MIB / system information / paging · experimental';
    case 'nr':
      return '5G NR SS/PBCH block search · MIB · experimental';
    case 'nbiot':
      return 'NB-IoT anchor carrier · MIB-NB / SIB1-NB · experimental';
    case 'wifi':
      return 'Wi-Fi DSSS/CCK, legacy OFDM and HT20 · experimental';
    case 'dsrc':
      return 'CEN DSRC downlink and uplink decoder · receive-only · experimental';
    case 'rfid':
      return 'UHF RFID EPC Gen2 reader commands and tag replies · receive-only · experimental';
    case 'custom':
      return `custom GFSK format ${config.custom.bitrate / 1000} kb/s · sync 0x${config.custom.sync.toUpperCase()} · user-defined, experimental`;
    case 'esb':
      return `Nordic ESB ${{ '250k': '250 kb/s', '1m': '1 Mb/s', '2m': '2 Mb/s' }[config.esb.rate]} ${config.esb.address === undefined ? 'promiscuous' : `address ${config.esb.address.toUpperCase()} CRC-${config.esb.crc * 8}`} decoder · experimental`;
    case 'ble':
      return `BLE ${config.blePhy === 'coded' ? 'Coded S2/S8' : (config.blePhy ?? '1m').toUpperCase()} ${config.bleDiscover ? 'connection discovery' : config.bleAccessAddress === undefined ? 'advertising' : 'fixed data channel'} decoder · experimental`;
    default:
      return '802.15.4 O-QPSK decoder · experimental';
  }
}
// Receiver settings for replaying one frame snapshot.
function snapshotConfig(iqConfig, packet) {
  // Metadata belongs to this packet's tuning, including BLE following epochs.
  // All-channel DSRC keeps its band-center tuning: the frame carries its channel.
  const config = {
    ...iqConfig,
    frequency: dsrcAllChannels(iqConfig) ? iqConfig.frequency : packet.frequencyHz / 1e6,
    bleFollow: false,
    bleAuxFollow: false,
    blePeriodicFollow: false,
  };
  if (packet.protocol === 'gps')
    config.gpsContext = { prn: packet.gpsPrn, dopplerHz: packet.gpsDopplerHz };
  if (packet.protocol === 'lte' && packet.lteContext) config.lteContext = { ...packet.lteContext };
  if (packet.protocol === 'nr' && packet.nrContext) config.nrContext = { ...packet.nrContext };
  // A one-frame snapshot cannot confirm a promiscuous address again on
  // replay, so record the address and CRC length this frame was received with.
  if (packet.protocol === 'esb')
    config.esb = {
      rate: packet.phy,
      address: Buffer.from(packet.bytes.slice(0, packet.esbAddressWidth)).toString('hex'),
      crc: packet.esbCrcBytes,
    };
  if (packet.protocol === 'ble') {
    if (packet.bleRole) config.bleRole = packet.bleRole;
    config.blePhy = packet.phy?.startsWith('coded') ? 'coded' : (packet.phy ?? '1m');
    config.bleAccessAddress =
      (packet.bytes[0] |
        (packet.bytes[1] << 8) |
        (packet.bytes[2] << 16) |
        (packet.bytes[3] << 24)) >>>
      0;
    config.bleCrcInit = packet.crcInit;
    config.bleAdvertising = config.bleAccessAddress === 0x8e89bed6;
    if (config.bleAdvertising) {
      delete config.bleAccessAddress;
      delete config.bleCrcInit;
    }
  }
  return config;
}
/**
 * The receiver process, with the IQ state of its reception kept beside it.
 * @typedef {import('node:child_process').ChildProcessWithoutNullStreams & {
 *   iqRecording?: boolean, iqSession?: string, iqPackets?: Map<any, any>,
 *   iqConfig?: any, iqSequence?: number, iqPaused?: boolean,
 *   iqPauseComplete?: any, iqPending?: any }} RadioChild
 */
function createRadio(
  sendSpectrum,
  sendStatus,
  dependencies = { spawn, execFile },
  sendPacket = (_packet) => {},
  sendRecording = (_recording) => {},
  sendSweep = (_sweep) => {},
  sendMaskTrigger = (_trigger, _config) => {},
) {
  let processHandle = null,
    stopping = null,
    maskDirectory = null;
  // USB hot plugging. A reception the person started (options.reconnect)
  // that ends because its device went away waits for the device and starts
  // again by itself; a Pluto plugged back in gets a new USB address.
  // `recovery` counts requests: start, stop and pause end any wait.
  let recovery = 0,
    waiting = null;
  const restarts = [];
  function endWait() {
    ++recovery;
    if (waiting) clearInterval(waiting);
    const was = waiting !== null;
    waiting = null;
    return was;
  }
  // Where the configured device is now: present, and for a Pluto its USB URI.
  async function locate(config) {
    if (config.backend === 'pluto') {
      const result = await iio.info(dependencies.execFile, { backend: 'pluto' });
      const usb = (result.iioDevices ?? []).filter((d) => d.uri.startsWith('usb:'));
      const serial = config.iio.serial?.toLowerCase();
      const device = serial
        ? usb.find((d) => d.description.toLowerCase().includes(`serial=${serial}`))
        : (usb.find((d) => d.uri === config.iio.uri) ?? (usb.length === 1 ? usb[0] : undefined));
      return device ? { present: true, uri: device.uri } : { present: false };
    }
    const result = await hackrfDevices(dependencies.execFile);
    const serials = result.serials ?? [];
    return { present: config.serial ? serials.includes(config.serial) : serials.length > 0 };
  }
  // The receiver ended with an error. Device gone: wait for it. Device back
  // at another address, or lost after streaming: start again. Device there
  // and it never streamed: a real error, shown as it is.
  async function recover(config, options, streamed, error) {
    const id = ++recovery;
    const name = config.backend === 'pluto' ? 'Pluto' : 'HackRF';
    const resume = (found) => {
      const now = Date.now();
      while (restarts.length && now - restarts[0] > 15000) restarts.shift();
      if (restarts.length >= 3) {
        sendStatus({ state: 'error', message: error });
        return;
      }
      restarts.push(now);
      const moved = config.backend === 'pluto' && found.uri !== config.iio.uri;
      const next = moved ? { ...config, iio: { ...config.iio, uri: found.uri } } : config;
      sendStatus({
        state: 'starting',
        message: `${name} found again · resuming reception…`,
        ...(moved ? { iioUri: found.uri } : {}),
      });
      enqueue(() => (id === recovery ? start(next, undefined, options) : undefined)).catch((e) =>
        sendStatus({ state: 'error', message: e.message }),
      );
    };
    let found;
    try {
      found = await locate(config);
    } catch {
      found = { present: false };
    }
    if (id !== recovery) return;
    if (found.present) {
      const moved = config.backend === 'pluto' && found.uri !== config.iio.uri;
      if (!streamed && !moved) return sendStatus({ state: 'error', message: error });
      return resume(found);
    }
    sendStatus({
      state: 'starting',
      waitingForDevice: true,
      message: `${name} not found on USB · plug it in: reception resumes by itself`,
    });
    let checking = false;
    waiting = setInterval(async () => {
      if (checking || id !== recovery) return;
      checking = true;
      try {
        found = await locate(config);
      } catch {
        found = { present: false };
      }
      checking = false;
      if (id !== recovery || !found.present) return;
      clearInterval(waiting);
      waiting = null;
      resume(found);
    }, dependencies.reconnectMs ?? 2000);
  }
  function info(request) {
    if (request?.backend === 'fsw') return fsw.info(dependencies.execFile, request);
    if (request !== undefined) return iio.info(dependencies.execFile, request);
    return hackrfDevices(dependencies.execFile);
  }
  async function stop() {
    if (endWait()) sendStatus({ state: 'idle', message: 'Native receiver stopped' });
    if (stopping) return stopping;
    const child = processHandle;
    if (!child) return;
    stopping = new Promise((resolve) => {
      // EOF is a portable graceful-stop request. Force termination handles a stuck process/output pipe.
      const timer = setTimeout(() => child.kill('SIGKILL'), child.iqRecording ? 15000 : 2000);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end('stop\n');
    });
    await stopping;
    stopping = null;
  }
  async function start(config, recording, options = {}) {
    validate(config);
    endWait();
    await stop();
    sendStatus({
      state: 'starting',
      message:
        config.backend === 'fsw'
          ? 'Connecting to the FSW…'
          : config.backend === 'pluto'
            ? 'Opening Pluto receiver…'
            : 'Opening native libhackrf receiver…',
    });
    if (config.sweep && recording) throw new Error('A sweep cannot record IQ');
    const args = config.sweep
      ? sweepArguments(config)
      : receiverArguments(config, recording, maskDirectory);
    const child = /** @type {RadioChild} */ (
      dependencies.spawn(
        config.backend === 'fsw'
          ? fsw.executable()
          : config.backend === 'pluto'
            ? iio.executable()
            : executable(config.decoder),
        args,
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )
    );
    child.iqRecording = Boolean(recording);
    child.iqSession = randomUUID();
    child.iqPackets = new Map();
    child.iqConfig = { ...config, ...(config.iio ? { iio: { ...config.iio } } : {}) };
    child.iqSequence = 0;
    processHandle = child;
    let errors = '',
      failed = false,
      received = false,
      follow = undefined,
      auxFollow = undefined,
      periodicFollow = undefined;
    const fail = (message) => {
      if (!failed) {
        failed = true;
        sendStatus({ state: 'error', message });
      }
    };
    const read = eventReader(
      (event) => {
        if (failed) return;
        if (event.type === 'sweep') {
          if (!config.sweep) throw new Error('Unexpected native sweep');
          if (!received) {
            received = true;
            sendStatus({ state: 'streaming', message: 'Native wideband sweep · power only' });
          }
          sendSweep(event);
          return;
        }
        if (event.type === 'iq-retained') {
          child.iqPaused = true;
          child.iqPauseComplete?.();
          sendStatus({ state: 'idle', message: 'Receiver stopped · frame IQ retained' });
          return;
        }
        if (event.type === 'iq-snapshot') {
          child.iqPending?.finish(event.error ? new Error(event.error) : null, event);
          return;
        }
        if (event.type === 'mask-trigger') {
          if (!config.mask) throw new Error('Unexpected mask trigger');
          sendMaskTrigger(validateMaskTrigger(event, maskDirectory), child.iqConfig);
          return;
        }
        if (event.type === 'iq-recording') {
          if (
            config.backend === 'pluto' &&
            (!Number.isInteger(event.adcBits) || event.adcBits < 2 || event.adcBits > 16)
          )
            throw new Error('Invalid Pluto recording format');
          if (config.backend === 'fsw' && event.adcBits !== 16)
            throw new Error('Invalid FSW recording format');
          if (!recording) throw new Error('Unexpected IQ recording');
          sendRecording(event);
          return;
        }
        if (event.type === 'follow') {
          if (!config.bleFollow) throw new Error('Unexpected native following status');
          received = true;
          follow = event;
          sendStatus({ state: 'streaming', message: event.message, follow: event });
          return;
        }
        if (event.type === 'periodic-follow') {
          if (!config.blePeriodicFollow)
            throw new Error('Unexpected native periodic following status');
          received = true;
          periodicFollow = event;
          sendStatus({
            state: 'streaming',
            message: event.message,
            auxFollow,
            periodicFollow: event,
          });
          return;
        }
        if (event.type === 'aux-follow') {
          if (!config.bleAuxFollow && !config.blePeriodicFollow)
            throw new Error('Unexpected native auxiliary following status');
          received = true;
          auxFollow = event;
          sendStatus({
            state: 'streaming',
            message: periodicFollow?.message ?? event.message,
            auxFollow: event,
            periodicFollow,
          });
          return;
        }
        if (!received) {
          received = true;
          sendStatus({
            state: 'streaming',
            message: `Native receiver · ${decoderDescription(config)}`,
          });
        }
        if (config.backend === 'pluto' && event.type === 'spectrum') {
          if (
            !Number.isInteger(event.adcBits) ||
            event.adcBits < 2 ||
            event.adcBits > 16 ||
            (event.transportContinuity !== 'unverified' &&
              event.transportContinuity !== 'checked') ||
            (event.deviceOverflows !== undefined &&
              (!Number.isSafeInteger(event.deviceOverflows) || event.deviceOverflows < 0))
          )
            throw new Error('Invalid Pluto sample format');
          child.iqConfig.iio.adcBits = event.adcBits;
        }
        if (event.type === 'packet') {
          const iqRef = `${child.iqSession}:${++child.iqSequence}`;
          event.iqRef = iqRef;
          child.iqPackets.set(iqRef, event);
          if (child.iqPackets.size > 2000)
            child.iqPackets.delete(child.iqPackets.keys().next().value);
          sendPacket(event);
        } else sendSpectrum(event);
      },
      (error, count) => {
        // Reported, not fatal: the first one, then every hundredth.
        if (count === 1 || count % 100 === 0)
          console.warn(`Dropped invalid native event (${count} so far): ${error.message}`);
      },
    );
    child.stdout.on('data', (chunk) => {
      if (failed) return;
      try {
        read(chunk);
      } catch (error) {
        fail(error.message);
        child.kill();
      }
    });
    child.stderr.on('data', (chunk) => {
      errors = (errors + chunk.toString()).slice(-3000);
    });
    child.stdin.on('error', () => {}); // A device failure may close stdin before a stop request arrives.
    child.on('error', (/** @type {NodeJS.ErrnoException} */ error) =>
      fail(
        error.code === 'ENOENT'
          ? 'Native receiver not found. Run npm run native:build or set AIRWOLF_RADIO_PATH.'
          : error.message,
      ),
    );
    child.on('close', (code) => {
      child.iqPauseComplete?.();
      child.iqPending?.finish(new Error('Receiver stopped before IQ could be retrieved'));
      child.iqPackets.clear();
      const errorText = errors
        .split(/\r?\n/)
        .filter((line) => line.trim() && !/^delivered_samples=/.test(line))
        .join('\n')
        .trim();
      if (processHandle === child) processHandle = null;
      if (failed) return;
      if (
        !stopping &&
        code !== 0 &&
        options.reconnect &&
        !recording &&
        !config.sweep &&
        config.backend !== 'fsw' &&
        !config.iio?.uri.startsWith('ip:')
      ) {
        void recover(
          config,
          options,
          received,
          errorText || 'Native receiver stopped unexpectedly',
        );
        return;
      }
      sendStatus(
        stopping || code === 0
          ? {
              state: 'idle',
              message:
                !stopping && (periodicFollow || follow || auxFollow)
                  ? (periodicFollow || follow || auxFollow).message
                  : 'Native receiver stopped',
              ...(!stopping && follow ? { follow } : {}),
              ...(!stopping && auxFollow ? { auxFollow } : {}),
              ...(!stopping && periodicFollow ? { periodicFollow } : {}),
            }
          : {
              state: 'error',
              message: errorText.includes('Access denied')
                ? `${errorText} · Close other receivers using this HackRF, or check USB permissions.`
                : errorText || 'Native receiver stopped unexpectedly',
            },
      );
    });
  }
  async function pause() {
    if (endWait()) sendStatus({ state: 'idle', message: 'Native receiver stopped' });
    const child = processHandle;
    if (!child || child.iqPaused) return;
    if (child.iqRecording) return stop();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 5000);
      child.iqPauseComplete = () => {
        clearTimeout(timer);
        child.iqPauseComplete = null;
        resolve();
      };
      child.stdin.write('pause\n');
    });
  }
  let snapshotSequence = 0;
  async function snapshot(reference, destination) {
    const child = processHandle;
    const packet = typeof reference === 'string' && child?.iqPackets.get(reference);
    if (!packet)
      throw new Error(
        'This frame’s IQ is no longer retained. View or save it before retuning or closing the session.',
      );
    if (!packet.iqToken)
      throw new Error(
        'Original IQ is unavailable for this frame (missing samples or outside the retention window).',
      );
    const request = ++snapshotSequence;
    const event = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Timed out retrieving frame IQ')), 10000);
      const finish = (error, value) => {
        if (value && value.request !== request) return;
        clearTimeout(timer);
        child.iqPending = null;
        if (error) reject(error);
        else resolve(value);
      };
      child.iqPending = { finish };
      child.stdin.write(
        `iq-snapshot ${request} ${packet.iqToken} ${Buffer.from(destination, 'utf8').toString('hex')}\n`,
        (error) => {
          if (error) finish(error);
        },
      );
    });
    const config = snapshotConfig(child.iqConfig, packet);
    return { ...event, packet, config };
  }
  let operation = Promise.resolve();
  const enqueue = (fn) => {
    const next = operation.then(fn);
    operation = next.catch(() => {});
    return next;
  };
  return {
    info,
    // Where the receiver writes mask trigger recordings (the app's own folder).
    setMaskDirectory: (directory) => {
      maskDirectory = directory;
    },
    pause: () => enqueue(pause),
    snapshot: (reference, destination) => enqueue(() => snapshot(reference, destination)),
    start: (config, recording, options) => enqueue(() => start(config, recording, options)),
    stop: () => enqueue(stop),
  };
}
module.exports = {
  createRadio,
  validate,
  eventReader,
  validateSpectrum: events.validateSpectrum,
  validatePacket,
  validateFollow: events.validateFollow,
  validateAuxFollow: events.validateAuxFollow,
  validatePeriodicFollow: events.validatePeriodicFollow,
  validateRecording: events.validateRecording,
  validateMask,
  validateMaskTrigger,
  validateSweepEvent: events.validateSweepEvent,
};
