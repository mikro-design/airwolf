const gps = require('./gps-context.cjs');
const { loraArguments } = require('./lora-context.cjs');
const { esbReplayArguments } = require('./esb-context.cjs');
const { customReplayArguments } = require('./custom-context.cjs');
const { ALL_CHANNELS_HZ, dsrcAllChannels, receiverCenterHz } = require('./dsrc-context.cjs');
// Only metadata and bounded plot summaries cross this bridge. IQ stays in native files.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { existsSync, constants: fsConstants } = require('node:fs');
const { validate, validatePacket } = require('./radio.cjs');
const MAX_SAMPLES = 134217728;
// Working folders (a take being recorded, an export being assembled) carry
// their owner. After a crash they are removed once that owner has exited.
// Without a live local owner (older versions, another host on a shared home)
// a folder is removed only when it is a day old: no take or export lasts that
// long (134217728 samples is under 7 s at 20 MS/s).
const OWNER = 'owner.json';
const claim = (dir) =>
  fs.writeFile(
    path.join(dir, OWNER),
    JSON.stringify({ pid: process.pid, host: os.hostname(), started: Date.now() }),
  );
async function abandoned(dir, now = Date.now()) {
  let owner = null;
  try {
    owner = JSON.parse(await fs.readFile(path.join(dir, OWNER), 'utf8'));
  } catch {
    /* no owner record */
  }
  if (owner?.host === os.hostname() && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
    if (owner.pid === process.pid) return false;
    try {
      process.kill(owner.pid, 0);
      return false;
    } catch (error) {
      if (error.code === 'ESRCH') return true;
      return false; // EPERM: alive, another user's
    }
  }
  return now - (await fs.lstat(dir)).mtimeMs > 24 * 3600 * 1000;
}
function executable(decoder = '') {
  const name =
    (decoder === 'gps'
      ? 'airwolf-gps-radio'
      : decoder === 'lte' || decoder === 'nr'
        ? 'airwolf-lte-radio'
        : decoder === 'lora'
          ? 'airwolf-lora-radio'
          : 'airwolf-iq') + (process.platform === 'win32' ? '.exe' : '');
  return (
    (decoder === 'gps'
      ? process.env.AIRWOLF_GPS_RADIO_PATH
      : decoder === 'lte' || decoder === 'nr'
        ? process.env.AIRWOLF_LTE_RADIO_PATH
        : decoder === 'lora'
          ? process.env.AIRWOLF_LORA_RADIO_PATH
          : process.env.AIRWOLF_IQ_PATH) ||
    [
      process.resourcesPath && path.join(process.resourcesPath, 'native', name),
      path.join(__dirname, '../native/build/bin', name),
    ]
      .filter(Boolean)
      .find(existsSync)
  );
}
function range(capture, first, end) {
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(end) ||
    first < 0 ||
    end <= first ||
    end > capture.samples
  )
    throw new Error('Select a non-empty range within this take');
}
function observedPackets(packets, capture) {
  return (Array.isArray(packets) ? packets : []).slice(0, 8192).flatMap((packet) => {
    try {
      validatePacket(packet);
      range(capture, packet.firstSample, packet.endSample);
      if (
        packet.sampleRateHz !== capture.sampleRateHz ||
        Math.abs(packet.frequencyHz - capture.centerFrequencyHz) >= capture.sampleRateHz / 2 ||
        (packet.loraReplayEndSample !== undefined &&
          packet.loraReplayEndSample > capture.samples) ||
        (packet.integrity !== undefined &&
          !['valid', 'invalid', 'unchecked'].includes(packet.integrity))
      )
        return [];
      return [packet];
    } catch {
      // An annotation is an observation, never evidence that these IQ samples
      // decode. Reject malformed context before presenting it as a selectable lane.
      return [];
    }
  });
}
function shiftPacketRange(packet, origin, end) {
  return {
    ...packet,
    firstSample: packet.firstSample - origin,
    endSample: packet.endSample - origin,
    ...(packet.protocol === 'gps'
      ? {
          gpsNavFirstSample: packet.gpsNavFirstSample - origin,
          gpsNavEndSample: packet.gpsNavEndSample - origin,
        }
      : {}),
    ...(packet.loraReplayEndSample !== undefined
      ? { loraReplayEndSample: Math.min(packet.loraReplayEndSample, end) - origin }
      : {}),
    ...(packet.lteTransportFirstSample !== undefined && packet.lteTransportEndSample !== undefined
      ? {
          lteTransportFirstSample: packet.lteTransportFirstSample - origin,
          lteTransportEndSample: packet.lteTransportEndSample - origin,
        }
      : {}),
  };
}
function observationDistance(packet, reference) {
  if (
    reference.protocol !== packet.protocol ||
    reference.frequencyHz !== packet.frequencyHz ||
    reference.sampleRateHz !== packet.sampleRateHz ||
    reference.firstSample >= packet.endSample ||
    reference.endSample <= packet.firstSample ||
    reference.bytes.length !== packet.bytes.length ||
    !reference.bytes.every((byte, index) => byte === packet.bytes[index])
  )
    return Infinity;
  if (
    packet.protocol === 'ble' &&
    (packet.bleRole !== reference.bleRole ||
      packet.phy !== reference.phy ||
      packet.crcInit !== reference.crcInit)
  )
    return Infinity;
  // Identical MPDUs within an A-MPDU share the whole PPDU's IQ span. Their
  // delimiter offsets distinguish occurrences without inventing per-byte timing.
  if (
    packet.protocol === 'wifi' &&
    reference.wifiHt?.aggregateOffset !== packet.wifiHt?.aggregateOffset
  )
    return Infinity;
  // LTE's selectable interval includes acquisition/combining context. Repeated
  // broadcasts can therefore have identical bytes and overlapping intervals;
  // use the freshly decoded physical occurrence, never bytes alone.
  if (
    packet.protocol === 'lte' &&
    (reference.ltePci !== packet.ltePci ||
      reference.lteSfn !== packet.lteSfn ||
      reference.lteTdd !== packet.lteTdd ||
      (reference.lteChannel ?? 'bcch-bch') !== (packet.lteChannel ?? 'bcch-bch') ||
      (reference.lteSubframe ?? 0) !== (packet.lteSubframe ?? 0))
  )
    return Infinity;
  // One cell's MIB repeats every 20 ms within an 80 ms SFN period: tell the
  // occurrences apart by cell, frame and block.
  if (
    packet.protocol === 'nr' &&
    (reference.nrPci !== packet.nrPci ||
      reference.nrSfn !== packet.nrSfn ||
      reference.nrHalfFrame !== packet.nrHalfFrame ||
      reference.nrSsbIndex !== packet.nrSsbIndex ||
      reference.nrSsbFrequencyHz !== packet.nrSsbFrequencyHz)
  )
    return Infinity;
  // Downlink and uplink frames can carry identical bytes; keep the link apart.
  if (
    packet.protocol === 'dsrc' &&
    (reference.phy !== packet.phy || reference.dsrcSubcarrierHz !== packet.dsrcSubcarrierHz)
  )
    return Infinity;
  if (
    packet.protocol === 'esb' &&
    (reference.phy !== packet.phy || reference.esbCrcBytes !== packet.esbCrcBytes)
  )
    return Infinity;
  if (
    packet.protocol === 'gps' &&
    (reference.gpsPrn !== packet.gpsPrn ||
      reference.gpsTow !== packet.gpsTow ||
      reference.gpsSubframe !== packet.gpsSubframe)
  )
    return Infinity;
  return Math.abs(
    (reference.gpsNavFirstSample ?? reference.lteTransportFirstSample ?? reference.firstSample) -
      (packet.gpsNavFirstSample ?? packet.lteTransportFirstSample ?? packet.firstSample),
  );
}
function sampleFormat(item) {
  const datatype =
    item.datatype ??
    (item.config?.backend === 'pluto' || item.config?.backend === 'fsw' ? 'ci16_le' : 'ci8');
  const bits = item.adcBits ?? item.config?.iio?.adcBits ?? (datatype === 'ci8' ? 8 : 16);
  if (
    !['ci8', 'ci16_le'].includes(datatype) ||
    !Number.isInteger(bits) ||
    (datatype === 'ci8' ? bits !== 8 : bits < 2 || bits > 16)
  )
    throw new Error('Unsupported IQ sample format or ADC bit depth');
  return { datatype, bits, bytes: datatype === 'ci8' ? 2 : 4 };
}
function formatArguments(item) {
  const f = sampleFormat(item);
  return f.datatype === 'ci8' ? [] : ['--iq-format', f.datatype, f.bits];
}
function createIqCapture({ directory, radio, emit, chooseOpen, chooseSave }) {
  const takes = new Map();
  let active = null,
    finalizing = Promise.resolve(),
    generation = 0,
    decodeSequence = 0;
  const analyses = new Map();
  // Exports are not analyses: removing or switching takes must not cancel them.
  const exports = new Set();
  const overviewRequests = { timeline: 0, detail: 0 };
  function cancelAnalysis() {
    ++decodeSequence;
    ++overviewRequests.timeline;
    ++overviewRequests.detail;
    for (const key of analyses.keys()) cancel(key);
  }
  const lastDecodes = new Map();
  // Mask trigger recordings: the receiver writes them here (one folder per app
  // instance), and each becomes a take. Recent live packets are kept so a
  // take lists the frames decoded inside it.
  const maskDirectory = path.join(directory, `.mask-${process.pid}`);
  let maskTakes = 0,
    maskQueue = Promise.resolve(),
    maskError = null;
  const recent = [];
  const state = () => ({
    maskTakes,
    ...(maskError ? { maskError } : {}),
    active: active && {
      id: active.id,
      started: active.started,
      seconds: active.seconds,
      saving: Boolean(active.event),
    },
    captures: [...takes.values()]
      .map(({ file, packets, ...item }) => ({ ...item, packetCount: packets.length }))
      .sort((a, b) => b.created.localeCompare(a.created)),
  });
  const publish = () => emit(state());
  const captureDir = (id) => path.join(directory, id);
  const persist = async (item) => {
    const dir = captureDir(item.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'take.json.part'), JSON.stringify(item));
    await fs.rename(path.join(dir, 'take.json.part'), path.join(dir, 'take.json'));
  };
  // Only this instance's own takes are removed: another Airwolf instance may be
  // recording into the shared library, so unknown folders are left alone.
  const discard = (id) => fs.rm(captureDir(id), { recursive: true, force: true }).catch(() => {});
  const ready = (async () => {
    await fs.mkdir(directory, { recursive: true });
    for (const id of await fs.readdir(directory)) {
      if (!/^[0-9a-f-]{36}$/.test(id)) continue;
      try {
        const item = JSON.parse(await fs.readFile(path.join(captureDir(id), 'take.json'), 'utf8'));
        if (
          item.id === id &&
          Number.isSafeInteger(item.samples) &&
          item.samples > 0 &&
          (await fs.stat(item.file)).size === item.samples * sampleFormat(item).bytes
        ) {
          if (item.imported) item.packets = observedPackets(item.packets, item);
          takes.set(id, item);
          continue;
        }
      } catch {
        /* An interrupted take is not presented as a complete recording. */
      }
      // Its owner may still be recording it; otherwise it is a crash's leftover.
      try {
        const dir = captureDir(id);
        if ((await fs.lstat(dir)).isDirectory() && (await abandoned(dir)))
          await fs.rm(dir, { recursive: true, force: true });
      } catch {
        /* left for the next start */
      }
    }
  })();
  function get(id) {
    const item = takes.get(id);
    if (!item) throw new Error('IQ take is no longer available');
    return item;
  }
  function cancel(key) {
    analyses.get(key)?.kill();
    analyses.delete(key);
  }
  function native(args, key = null, track = null) {
    if (key) cancel(key);
    return new Promise((resolve, reject) => {
      const binary = executable(args[0] === 'decode' ? args[4] : '');
      if (!binary)
        return reject(new Error('Native IQ tools are missing. Rebuild or reinstall Airwolf.'));
      const child = execFile(
        binary,
        args.map(String),
        { timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          if (key && analyses.get(key) === child) analyses.delete(key);
          track?.delete(child);
          if (error) return reject(new Error(stderr.trim() || error.message));
          try {
            resolve(JSON.parse(stdout));
          } catch {
            reject(new Error('Invalid native IQ response'));
          }
        },
      );
      if (key) analyses.set(key, child);
      track?.add(child);
    });
  }
  async function start(config, seconds) {
    const requestedGeneration = generation;
    await ready;
    await finalizing;
    if (requestedGeneration !== generation)
      throw new Error('IQ capture was cancelled while starting');
    if (active) throw new Error('An IQ take is already recording');
    // A take records continuously; the mask trigger is a live-reception mode.
    if (config?.mask !== undefined) {
      config = { ...config };
      delete config.mask;
    }
    validate(config);
    if (config.bleFollow || config.bleAuxFollow || config.blePeriodicFollow)
      throw new Error(
        'Turn off BLE Follow controls before recording a fixed-frequency IQ take; select a received frame to view its retained IQ',
      );
    if (
      !Number.isFinite(seconds) ||
      seconds < 0.05 ||
      Math.round(seconds * config.sampleRate * 1e6) > MAX_SAMPLES
    )
      throw new Error('IQ takes are limited to 134217728 samples; choose a shorter duration');
    const bytes = [...takes.values()]
      .filter((t) => !t.imported)
      .reduce((n, t) => n + t.samples * sampleFormat(t).bytes, 0);
    if (bytes + seconds * config.sampleRate * 1e6 * sampleFormat({ config }).bytes > 2 * 1024 ** 3)
      throw new Error('The take library has reached 2 GiB. Export and remove older takes first.');
    // Reserve before the first await so two IPC requests cannot start two takes.
    const take = {
      id: randomUUID(),
      config: { ...config },
      seconds,
      started: Date.now(),
      packets: [],
      packetBytes: 0,
      packetOverflow: 0,
      event: null,
    };
    active = take;
    publish();
    try {
      await radio.stop();
      await fs.mkdir(captureDir(take.id), { recursive: true });
      await claim(captureDir(take.id));
      if (requestedGeneration !== generation)
        throw new Error('IQ capture was cancelled while starting');
      take.file = path.join(captureDir(take.id), 'samples.iq');
      // Ignore the previous receiver's idle status until this recording is armed.
      take.armed = true;
      await radio.start(config, {
        path: take.file,
        samples: Math.round(seconds * config.sampleRate * 1e6),
      });
    } catch (error) {
      if (active === take) active = null;
      await discard(take.id);
      publish();
      throw error;
    }
    return state();
  }
  function onPacket(packet) {
    recent.push(packet);
    if (recent.length > 4096) recent.splice(0, recent.length - 2048);
    if (!active?.armed) return;
    const cost = packet.bytes.length * 4 + 512;
    if (active.packets.length < 4096 && active.packetBytes + cost <= 2 * 1024 * 1024) {
      active.packets.push(packet);
      active.packetBytes += cost;
    } else active.packetOverflow++;
  }
  function onRecording(event) {
    if (!active?.armed) return;
    if (active.config.backend === 'pluto') {
      if (!Number.isInteger(event.adcBits) || event.adcBits < 2 || event.adcBits > 16)
        throw new Error('Invalid Pluto recording format');
      active.config = { ...active.config, iio: { ...active.config.iio, adcBits: event.adcBits } };
    }
    active.event = event;
    publish();
  }
  function onStatus(status) {
    if (!active?.armed || !['error', 'idle'].includes(status.state) || active.finishing) return;
    const take = active;
    take.finishing = true;
    finalizing = (async () => {
      const e = take.event;
      if (!e || e.error || !e.samples)
        throw new Error(e?.error || status.message || 'IQ recording did not finish');
      if ((await fs.stat(take.file)).size !== e.samples * sampleFormat(take).bytes)
        throw new Error('IQ recording size is incomplete');
      const rate = take.config.sampleRate * 1e6;
      const item = {
        id: take.id,
        name: `Take ${new Date(take.started).toLocaleTimeString()}`,
        created: new Date(take.started).toISOString(),
        file: take.file,
        imported: false,
        samples: e.samples,
        firstSample: e.firstSample,
        sampleRateHz: rate,
        centerFrequencyHz: receiverCenterHz(
          take.config.decoder,
          Math.round(take.config.frequency * 1e6),
          rate,
        ),
        config: take.config,
        epochMs: e.epochMs,
        synthetic: e.synthetic,
        reason: e.reason,
        queueDroppedSamples: e.queueDroppedSamples,
        ...(e.deviceShortfalls ? { deviceShortfalls: e.deviceShortfalls } : {}),
        packetOverflow: take.packetOverflow,
        packets: take.packets
          .filter((p) => p.firstSample >= e.firstSample && p.endSample <= e.endSample)
          .map((p) => ({
            ...shiftPacketRange(p, e.firstSample, e.endSample),
          })),
      };
      await persist(item);
      takes.set(item.id, item);
    })()
      .catch(async (error) => {
        take.failure = error.message;
        // Failed takes are never listed, so they must not keep their samples.
        await discard(take.id);
      })
      .finally(() => {
        if (active === take) active = null;
        emit({ ...state(), error: take.failure });
      });
  }
  // Before a receiver with a mask starts: an empty folder of our own.
  async function prepareMask() {
    await ready;
    // Folders left by Airwolf instances that are no longer running.
    for (const name of await fs.readdir(directory)) {
      const pid = /^\.mask-(\d+)$/.exec(name)?.[1];
      if (!pid || Number(pid) === process.pid) continue;
      try {
        process.kill(Number(pid), 0);
      } catch (error) {
        if (error.code === 'ESRCH')
          await fs.rm(path.join(directory, name), { recursive: true, force: true });
      }
    }
    await fs.mkdir(maskDirectory, { recursive: true, mode: 0o700 });
    for (const name of await fs.readdir(maskDirectory))
      if (/^mask-\d+\.iq(\.part)?$/.test(name))
        await fs.rm(path.join(maskDirectory, name), { force: true });
    maskError = null;
    recent.length = 0;
    return maskDirectory;
  }
  function onMaskTrigger(event, config) {
    const at = `${(event.frequencyHz / 1e6).toFixed(3)} MHz`;
    maskQueue = maskQueue
      .then(async () => {
        if (event.error) throw new Error(event.error);
        const samples = event.endSample - event.firstSample;
        const bytes = sampleFormat({ config }).bytes;
        const library = [...takes.values()]
          .filter((t) => !t.imported)
          .reduce((n, t) => n + t.samples * sampleFormat(t).bytes, 0);
        if (library + samples * bytes > 2 * 1024 ** 3) {
          await fs.rm(event.path, { force: true });
          throw new Error('the take library has reached 2 GiB; export and remove older takes');
        }
        if ((await fs.stat(event.path)).size !== samples * bytes)
          throw new Error('the recording is incomplete');
        const id = randomUUID(),
          dir = captureDir(id),
          file = path.join(dir, 'samples.iq');
        await fs.mkdir(dir, { recursive: true });
        await claim(dir);
        await fs.rename(event.path, file);
        const rate = config.sampleRate * 1e6;
        const time = event.epochMs + (event.triggerFirstSample * 1000) / rate;
        const item = {
          id,
          name: `Mask trigger · ${at} · ${new Date(time).toLocaleTimeString()}`,
          created: new Date(time).toISOString(),
          file,
          imported: false,
          samples,
          firstSample: event.firstSample,
          sampleRateHz: rate,
          centerFrequencyHz: receiverCenterHz(
            config.decoder,
            Math.round(config.frequency * 1e6),
            rate,
          ),
          config: { ...config, mask: undefined },
          epochMs: event.epochMs,
          synthetic: false,
          reason: 'mask',
          trigger: {
            firstSample: event.triggerFirstSample - event.firstSample,
            endSample: event.triggerEndSample - event.firstSample,
            frequencyHz: event.frequencyHz,
            levelDb: event.levelDb,
            maskDb: event.maskDb,
          },
          queueDroppedSamples: 0,
          packetOverflow: 0,
          packets: recent
            .filter((p) => p.firstSample >= event.firstSample && p.endSample <= event.endSample)
            .slice(0, 4096)
            .map((p) => shiftPacketRange(p, event.firstSample, event.endSample)),
        };
        await persist(item);
        takes.set(id, item);
        maskTakes++;
        maskError = null;
      })
      .catch(async (error) => {
        await fs.rm(event.path, { force: true }).catch(() => {});
        maskError = `Mask trigger at ${at} not kept: ${error.message}`;
      })
      .finally(publish);
    return maskQueue;
  }
  async function stop() {
    generation++;
    if (active && !active.armed) {
      active = null;
      publish();
    }
    await radio.stop();
    await finalizing;
    return state();
  }
  let retrieving = false;
  async function frame(reference) {
    await ready;
    if (typeof reference !== 'string' || reference.length > 80)
      throw new Error('This frame has no recorded IQ');
    // Explicit takes and previous View IQ snapshots remain usable after RX stops.
    for (const item of takes.values()) {
      const index = item.packets.findIndex((p) => p.iqRef === reference);
      if (index >= 0) return { id: item.id, packet: index };
    }
    if (active?.packets.some((p) => p.iqRef === reference))
      throw new Error('Stop the IQ take to view this frame’s recorded samples.');
    if (retrieving) throw new Error('Frame IQ is already being retrieved');
    if (
      [...takes.values()]
        .filter((t) => !t.imported)
        .reduce((n, t) => n + t.samples * sampleFormat(t).bytes, 0) +
        320 * 1024 ** 2 >
      2 * 1024 ** 3
    )
      throw new Error('The take library has reached 2 GiB. Export and remove older takes first.');
    retrieving = true;
    const id = randomUUID(),
      dir = captureDir(id),
      file = path.join(dir, 'samples.iq');
    try {
      await fs.mkdir(dir, { recursive: true });
      await claim(dir);
      const e = await radio.snapshot(reference, file),
        p = e.packet;
      if (
        p.firstSample < e.firstSample ||
        p.endSample > e.endSample ||
        (await fs.stat(file)).size !==
          (e.endSample - e.firstSample) * sampleFormat({ config: e.config }).bytes
      )
        throw new Error('Frame IQ does not cover the original packet');
      const item = {
        id,
        file,
        name: `${p.protocol.toUpperCase()} frame · ${new Date(p.time).toLocaleTimeString()}`,
        created: new Date().toISOString(),
        imported: false,
        samples: e.endSample - e.firstSample,
        firstSample: e.firstSample,
        sampleRateHz: p.sampleRateHz,
        // All-channel DSRC frames carry their own channel; the LO is the band center.
        centerFrequencyHz: dsrcAllChannels(e.config)
          ? ALL_CHANNELS_HZ
          : p.frequencyHz +
            (['none', 'wifi', 'lte', 'nr', 'uwb'].includes(p.protocol) ? 0 : p.sampleRateHz / 4),
        config: e.config,
        epochMs: p.time - ((p.gpsNavFirstSample ?? p.firstSample) * 1000) / p.sampleRateHz,
        synthetic: p.synthetic,
        reason: 'frame',
        queueDroppedSamples: 0,
        packetOverflow: 0,
        packets: [
          {
            ...shiftPacketRange(p, e.firstSample, e.endSample),
          },
        ],
      };
      await persist(item);
      takes.set(id, item);
      publish();
      return { id, packet: 0 };
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true });
      throw error;
    } finally {
      retrieving = false;
    }
  }
  async function overview(id, first, end, columns, slot = 'timeline') {
    if (!['timeline', 'detail'].includes(slot)) throw new Error('Invalid IQ plot');
    const request = ++overviewRequests[slot];
    await ready;
    if (request !== overviewRequests[slot]) throw new Error('IQ plot cancelled');
    const item = get(id);
    range(item, first, end);
    if (!Number.isInteger(columns) || columns < 16 || columns > 2048)
      throw new Error('Invalid plot width');
    return native(
      ['overview', item.file, first, end - first, columns, ...formatArguments(item)],
      slot,
    );
  }
  async function decodeSelection(id, first, end, settings, selectedPacket) {
    const request = ++decodeSequence;
    cancel('decode');
    await ready;
    if (request !== decodeSequence) throw new Error('IQ decode cancelled');
    lastDecodes.clear();
    const item = get(id);
    range(item, first, end);
    if (
      selectedPacket !== undefined &&
      (!Number.isInteger(selectedPacket) ||
        selectedPacket < 0 ||
        selectedPacket >= item.packets.length)
    )
      throw new Error('Invalid selected IQ packet');
    if (end - first > MAX_SAMPLES) throw new Error('Select at most 256 MiB for decoding');
    // Receiver settings choose the decoder; the hardware is the take's own.
    // Replaying a recording must not depend on the radio selected now (a
    // Pluto with no URI chosen yet, say).
    const config = settings
      ? {
          ...settings,
          backend: item.config?.backend,
          iio: item.config?.iio,
          fsw: item.config?.fsw,
          serial: item.config?.serial,
          amp: undefined,
          antennaPower: undefined,
        }
      : item.config
        ? { ...item.config }
        : undefined;
    // Older frame snapshots stored the advertising AA as connection settings.
    if (
      config?.decoder === 'ble' &&
      config.bleAccessAddress === 0x8e89bed6 &&
      config.bleCrcInit === 0x555555
    ) {
      delete config.bleAccessAddress;
      delete config.bleCrcInit;
      config.bleAdvertising = true;
    }
    if (!config || !config.decoder || config.decoder === 'none')
      throw new Error(
        'No decoder settings stored. Select a matching protocol in receiver settings and use those settings for this take.',
      );
    // Prefer the selected observation's measured physical setup. Overlapping
    // acquisition windows may carry different CFO estimates for the same cell.
    const selected = item.packets[selectedPacket];
    if (
      !settings &&
      config.decoder === 'gps' &&
      selected?.protocol === 'gps' &&
      selected.firstSample < end &&
      selected.endSample > first
    )
      config.gpsContext = { prn: selected.gpsPrn, dopplerHz: selected.gpsDopplerHz };
    // A promiscuous receiver reports an address only after a second frame
    // confirms it, so replaying one recorded frame would find nothing. The
    // selected frame's address was confirmed on receipt: replay for it.
    if (
      !settings &&
      config.decoder === 'esb' &&
      config.esb?.address === undefined &&
      selected?.protocol === 'esb' &&
      selected.firstSample < end &&
      selected.endSample > first
    )
      config.esb = {
        rate: selected.phy,
        address: Buffer.from(selected.bytes.slice(0, selected.esbAddressWidth)).toString('hex'),
        crc: selected.esbCrcBytes,
      };
    if (
      !settings &&
      config.decoder === 'lte' &&
      selected?.lteContext &&
      selected.firstSample < end &&
      selected.endSample > first
    )
      config.lteContext = { ...selected.lteContext };
    // A snapshot carries the verified receiver setup. For a longer take, use
    // recorded context only when the selection has one unambiguous cell setup.
    // These are synchronization hints; native still checks DCI and the TB CRC.
    if (!settings && config.decoder === 'lte' && !config.lteContext) {
      const contexts = item.packets
        .filter(
          (p) => p.lteContext && p.protocol === 'lte' && p.firstSample < end && p.endSample > first,
        )
        .sort(
          (a, b) =>
            Math.abs(a.firstSample - first) +
            Math.abs(a.endSample - end) -
            Math.abs(b.firstSample - first) -
            Math.abs(b.endSample - end),
        )
        .map((p) => p.lteContext);
      if (
        contexts.length &&
        contexts.every((c) =>
          ['pci', 'prb', 'ports', 'tdd', 'extendedCp', 'phichExtended', 'phichResources'].every(
            (k) => c[k] === contexts[0][k],
          ),
        )
      )
        config.lteContext = { ...contexts[0] };
    }
    // An NR cell is reported only once a second block confirms its frame
    // timing; a short selection may hold one block. Search it with the cell's
    // recorded context: the selected MIB's, else one unambiguous in range.
    if (!settings && config.decoder === 'nr' && !config.nrContext) {
      const contexts = [
        ...(selected?.protocol === 'nr' &&
        selected.nrContext &&
        selected.firstSample < end &&
        selected.endSample > first
          ? [selected]
          : item.packets.filter(
              (p) =>
                p.protocol === 'nr' && p.nrContext && p.firstSample < end && p.endSample > first,
            )),
      ].map((p) => p.nrContext);
      if (
        contexts.length &&
        contexts.every((c) =>
          ['pci', 'scsKhz', 'ssbFrequencyHz'].every((k) => c[k] === contexts[0][k]),
        )
      )
        config.nrContext = { ...contexts[0] };
    }
    if (config.bleRole !== undefined) {
      if (config.decoder !== 'ble' || config.bleRole !== 'periodic-advertising')
        throw new Error('Invalid periodic IQ receiver role');
      // A role is recorded receive context, never inferred from an arbitrary AA
      // or user-entered settings. Require a validated observation in this take.
      const evidence = item.packets.filter(
        (p) =>
          p.bleRole === 'periodic-advertising' &&
          p.firstSample < end &&
          p.endSample > first &&
          p.frequencyHz === Math.round(config.frequency * 1e6) &&
          p.crcInit === config.bleCrcInit &&
          (p.bytes[0] | (p.bytes[1] << 8) | (p.bytes[2] << 16) | (p.bytes[3] << 24)) >>> 0 ===
            config.bleAccessAddress &&
          (p.phy?.startsWith('coded') ? 'coded' : p.phy) === (config.blePhy ?? '1m'),
      );
      if (!evidence.length || (settings && item.config?.bleRole !== 'periodic-advertising'))
        throw new Error('Periodic IQ decoding requires matching recorded receive context');
    } else if (
      config.decoder === 'ble' &&
      item.packets.some(
        (p) => p.bleRole === 'periodic-advertising' && p.firstSample < end && p.endSample > first,
      )
    ) {
      throw new Error('Use the stored periodic advertising settings for this IQ selection');
    }
    validate(config);
    if (config.sampleRate * 1e6 !== item.sampleRateHz)
      throw new Error('Decoder sample rate must match the recorded IQ');
    const frequency = Math.round(config.frequency * 1e6);
    const result = await native(
      [
        'decode',
        item.file,
        first,
        end - first,
        config.decoder,
        item.sampleRateHz,
        frequency,
        item.centerFrequencyHz,
        ...(config.decoder === 'esb'
          ? esbReplayArguments(config.esb)
          : config.decoder === 'custom'
            ? customReplayArguments(config.custom)
            : config.decoder === 'dsrc'
              ? ['1m', 0, 0]
              : [
                  config.blePhy ?? '1m',
                  config.bleAccessAddress ?? 0x8e89bed6,
                  config.bleCrcInit ?? 0x555555,
                ]),
        ...(config.bleRole === 'periodic-advertising' ? ['periodic-advertising'] : []),
        ...(config.decoder === 'lora' ? loraArguments(config.lora) : []),
        ...(config.gpsContext ? gps.acquisition(config.gpsContext) : []),
        ...(config.lteContext
          ? [
              config.lteContext.pci,
              config.lteContext.prb,
              config.lteContext.ports,
              Number(config.lteContext.tdd),
              Number(config.lteContext.extendedCp),
              Number(config.lteContext.phichExtended),
              config.lteContext.phichResources,
              config.lteContext.cfoHz,
            ]
          : []),
        ...(config.nrContext
          ? [
              config.nrContext.pci,
              config.nrContext.scsKhz,
              config.nrContext.ssbFrequencyHz,
              config.nrContext.cfoHz,
            ]
          : []),
        ...formatArguments(item),
      ],
      'decode',
    );
    if (request !== decodeSequence) throw new Error('IQ decode cancelled');
    if (
      result.firstSample !== first ||
      result.endSample !== end ||
      result.processedSamples !== end - first ||
      !Array.isArray(result.packets) ||
      result.packets.length > 256 ||
      !Number.isSafeInteger(result.omittedPackets) ||
      result.omittedPackets < 0 ||
      !Number.isFinite(result.elapsedMs) ||
      result.elapsedMs < 0
    )
      throw new Error('Invalid native IQ decode response');
    for (const p of result.packets) {
      validatePacket(p);
      if (
        p.protocol !== config.decoder ||
        (p.protocol === 'ble' && p.bleRole !== config.bleRole) ||
        // All-channel DSRC replays report each frame's own channel.
        (dsrcAllChannels(config) ? p.channel < 1 || p.channel > 4 : p.frequencyHz !== frequency) ||
        p.sampleRateHz !== item.sampleRateHz ||
        p.firstSample < first ||
        p.endSample > end ||
        !['valid', 'invalid', 'unchecked'].includes(p.integrity)
      )
        throw new Error('Decoded packet is outside the requested IQ selection');
      p.time =
        (item.epochMs ?? 0) +
        ((item.firstSample + (p.gpsNavFirstSample ?? p.firstSample)) * 1000) / item.sampleRateHz;
      // Match both bytes and overlapping time. Repeated identical ACKs must not
      // be associated with an unrelated packet elsewhere in the take.
      let distance = Infinity,
        ambiguous = false;
      item.packets.forEach((reference, index) => {
        const candidate = observationDistance(p, reference);
        if (candidate < distance) {
          p.referenceIndex = index;
          distance = candidate;
          ambiguous = false;
        } else if (Number.isFinite(candidate) && candidate === distance) {
          ambiguous = true;
        }
      });
      if (ambiguous) delete p.referenceIndex;
      if (p.referenceIndex !== undefined) {
        const reference = item.packets[p.referenceIndex];
        const restored = { ...p };
        const keys = [
          'bleAuxType',
          ...(p.bleRole === 'periodic-advertising' ? ['periodicEvent'] : []),
          'captureEpoch',
          'timeUncertaintyUs',
          'connectionEvent',
          'bleDirection',
          'deviceSerial',
        ];
        for (const key of keys) if (reference[key] !== undefined) restored[key] = reference[key];
        try {
          // Imported annotations are untrusted. Validate only these contextual
          // additions against the freshly recovered bytes, channel and PHY.
          validatePacket(restored);
          if (keys.some((key) => reference[key] !== undefined)) {
            for (const key of keys) if (reference[key] !== undefined) p[key] = restored[key];
            p.captureContext = 'matched-observation';
          }
        } catch {
          /* Keep the independent replay result when context is invalid. */
        }
      }
    }
    result.config = config;
    lastDecodes.set(id, { first, end, result });
    return result;
  }
  // Publish without replacing an existing file. Hard links are atomic, but FAT,
  // exFAT and some network or synced folders do not support them.
  async function publishNew(from, to) {
    try {
      await fs.link(from, to);
    } catch (error) {
      if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP', 'EXDEV', 'EINVAL'].includes(error.code))
        throw error;
      try {
        await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL);
      } catch (copyError) {
        if (copyError.code !== 'EEXIST') await fs.rm(to, { force: true });
        throw copyError;
      }
    }
  }
  const savesPending = new Set();
  function track(pending) {
    savesPending.add(pending);
    pending.then(
      () => savesPending.delete(pending),
      () => savesPending.delete(pending),
    );
    return pending;
  }
  // The renderer chooses where to save in a dialog; nothing it sends names a path.
  const save = (id, first, end, description) =>
    track(saveSelection(id, first, end, description, chooseSave));
  // Data tee exports go to a folder of the app's own choosing.
  const exportTo = (id, first, end, description, folder) =>
    track(
      saveSelection(id, first, end, description, async (name) => {
        await fs.mkdir(folder, { recursive: true, mode: 0o700 });
        // Repeated exports of one range are separate files.
        return path.join(folder, `${Date.now()}-${name}`);
      }),
    );
  async function saveSelection(id, first, end, description, choose) {
    await ready;
    const item = get(id);
    range(item, first, end);
    if (typeof description !== 'string' || description.length > 4096)
      throw new Error('Description is too long');
    const destination = await choose(
      `${item.name.replace(/[^a-z0-9-]/gi, '-')}-${first}-${end}.sigmf-meta`,
    );
    if (!destination) return null;
    const metaFile = destination.endsWith('.sigmf-meta')
      ? destination
      : `${destination}.sigmf-meta`;
    const dataFile = metaFile.slice(0, -11) + '.sigmf-data';
    // Keep an existing pair intact, including an orphan dataset whose metadata is missing.
    if (existsSync(metaFile) || existsSync(dataFile))
      throw new Error('That sample already exists. Choose a new filename.');
    await sweepExportFolders(path.dirname(metaFile));
    const temporary = await fs.mkdtemp(path.join(path.dirname(metaFile), '.airwolf-iq-'));
    try {
      await claim(temporary);
      const output = path.join(temporary, 'samples.iq');
      const result = await native(
        ['slice', item.file, first, end - first, output, ...formatArguments(item)],
        null,
        exports,
      );
      const observed = item.packets
        .filter((p) => p.firstSample >= first && p.endSample <= end)
        .map((p) => shiftPacketRange(p, first, end));
      const source = {
        captureId: item.id,
        epochMs: item.epochMs,
        firstSample: item.firstSample + first,
        endSample: item.firstSample + end,
        config:
          lastDecodes.get(id)?.first === first && lastDecodes.get(id)?.end === end
            ? lastDecodes.get(id).result.config
            : item.config,
        reason: item.reason,
        synthetic: item.synthetic,
        queueDroppedSamples: item.queueDroppedSamples,
        ...(item.deviceShortfalls ? { deviceShortfalls: item.deviceShortfalls } : {}),
        packetOverflow: item.packetOverflow,
      };
      const metadata = {
        global: {
          'core:datatype': sampleFormat(item).datatype,
          'airwolf:adc_bits': sampleFormat(item).bits,
          'airwolf:full_scale': 2 ** (sampleFormat(item).bits - 1),
          'core:sample_rate': item.sampleRateHz,
          'core:version': '1.2.6',
          'core:sha512': result.sha512,
          'core:hw': item.imported
            ? 'Imported IQ'
            : item.config?.backend === 'pluto'
              ? 'Pluto/AD936x'
              : item.config?.backend === 'fsw'
                ? 'R&S FSW'
                : 'HackRF One',
          'core:recorder': 'Airwolf',
          'core:description': description,
          'core:extensions': [{ name: 'airwolf', version: '1.0.0', optional: true }],
          'airwolf:source': source,
          ...(lastDecodes.get(id)?.first === first && lastDecodes.get(id)?.end === end
            ? {
                'airwolf:selection_decode': {
                  ...lastDecodes.get(id).result,
                  independentOracle: false,
                  packets: lastDecodes.get(id).result.packets.map(({ referenceIndex, ...p }) => ({
                    // References are local to the original take. Reopening
                    // recomputes matches against the exported annotations.
                    ...shiftPacketRange(p, first, end),
                  })),
                  firstSample: 0,
                  endSample: end - first,
                },
              }
            : {}),
        },
        captures: [
          {
            'core:sample_start': 0,
            'core:frequency': item.centerFrequencyHz,
            ...(item.epochMs === undefined
              ? {}
              : {
                  'core:datetime': new Date(
                    item.epochMs + ((item.firstSample + first) * 1000) / item.sampleRateHz,
                  ).toISOString(),
                }),
            'core:global_index': item.firstSample + first,
          },
        ],
        annotations: observed.map((p) => ({
          'core:sample_start': p.firstSample,
          'core:sample_count': p.endSample - p.firstSample,
          'core:label': `${p.protocol.toUpperCase()} · ${p.bytes.length} bytes`,
          'airwolf:observed_packet': p,
        })),
      };
      // Compact: indentation put every packet byte on its own line, so a take
      // at its 2 MiB packet budget exceeded the 8 MiB limit open() enforces.
      await fs.writeFile(path.join(temporary, 'metadata.json'), JSON.stringify(metadata) + '\n');
      await publishNew(output, dataFile);
      try {
        await publishNew(path.join(temporary, 'metadata.json'), metaFile);
      } catch (error) {
        await fs.unlink(dataFile);
        throw error;
      }
      return { path: metaFile, samples: result.samples, sha512: result.sha512 };
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
  // An export interrupted by a crash leaves its hidden working folder beside
  // the user's files. Only folders of exactly that shape are touched.
  async function sweepExportFolders(parent) {
    let names = [];
    try {
      names = await fs.readdir(parent);
    } catch {
      return;
    }
    for (const name of names) {
      if (!/^\.airwolf-iq-[A-Za-z0-9]{6}$/.test(name)) continue;
      const dir = path.join(parent, name);
      try {
        if (!(await fs.lstat(dir)).isDirectory()) continue;
        const entries = await fs.readdir(dir);
        if (!entries.every((n) => ['samples.iq', 'metadata.json', OWNER].includes(n))) continue;
        if (await abandoned(dir)) await fs.rm(dir, { recursive: true, force: true });
      } catch {
        /* left alone */
      }
    }
  }
  // Check and read through one handle: a FIFO or device would block or never
  // end, and a file that grows after a separate stat() would bypass the cap.
  async function readMetadata(metaFile) {
    const limit = 8 * 1024 * 1024;
    // O_NONBLOCK keeps open() itself from waiting for a FIFO writer.
    const handle = await fs
      .open(metaFile, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0))
      .catch((error) => {
        // Some platforms refuse to open a directory at all.
        if (error.code === 'EISDIR') throw new Error('SigMF metadata must be a regular file');
        throw error;
      });
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('SigMF metadata must be a regular file');
      if (info.size > limit) throw new Error('SigMF metadata exceeds 8 MiB');
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
        if (length > limit) throw new Error('SigMF metadata exceeds 8 MiB');
      }
      return buffer.toString('utf8', 0, length);
    } finally {
      await handle.close();
    }
  }
  async function open() {
    await ready;
    const metaFile = await chooseOpen();
    if (!metaFile) return null;
    const m = JSON.parse(await readMetadata(metaFile)),
      g = m.global;
    if (
      !['ci8', 'ci16_le'].includes(g?.['core:datatype']) ||
      (g['core:num_channels'] ?? 1) !== 1 ||
      !Number.isFinite(g['core:sample_rate']) ||
      g['core:sample_rate'] <= 0 ||
      g['core:sample_rate'] > 100e6 ||
      !Array.isArray(m.captures) ||
      m.captures.length !== 1 ||
      m.captures[0]['core:sample_start'] !== 0 ||
      (g['core:offset'] ?? 0) !== 0 ||
      (g['core:trailing_bytes'] ?? 0) !== 0 ||
      (m.captures[0]['core:header_bytes'] ?? 0) !== 0
    )
      throw new Error(
        'Open single-channel, fixed-tuning ci8 or ci16_le SigMF recordings with no headers or offsets',
      );
    const dataset =
      g['core:dataset'] || path.basename(metaFile).replace(/\.sigmf-meta$/, '.sigmf-data');
    if (
      typeof dataset !== 'string' ||
      !dataset.endsWith('.sigmf-data') ||
      /[/\\]/.test(dataset) ||
      dataset.includes('..')
    )
      throw new Error('SigMF dataset must be a filename beside its metadata');
    // lstat: a dataset that is a link (from an unpacked archive, say) could
    // point anywhere; the file the user chose must sit beside its metadata.
    const file = path.join(path.dirname(metaFile), dataset),
      data = await fs.lstat(file);
    if (data.isSymbolicLink())
      throw new Error('SigMF dataset is a link; copy the recording itself beside its metadata');
    if (!data.isFile()) throw new Error('SigMF dataset must be a regular file');
    const size = data.size;
    const format = sampleFormat({ datatype: g['core:datatype'], adcBits: g['airwolf:adc_bits'] });
    if (g['airwolf:full_scale'] !== undefined && g['airwolf:full_scale'] !== 2 ** (format.bits - 1))
      throw new Error('IQ full scale does not match its ADC bit depth');
    if (!size || size % format.bytes || size > 8 * 1024 ** 4)
      throw new Error('Invalid IQ dataset size');
    const center = m.captures[0]['core:frequency'];
    if (!Number.isFinite(center) || center < 0)
      throw new Error('SigMF capture needs a center frequency');
    const firstSample = m.captures[0]['core:global_index'] ?? 0;
    if (!Number.isSafeInteger(firstSample) || firstSample < 0)
      throw new Error('Invalid original sample index');
    const date = Date.parse(m.captures[0]['core:datetime']);
    const packets = observedPackets(
      (Array.isArray(m.annotations) ? m.annotations : [])
        .slice(0, 8192)
        .map((a) => a?.['airwolf:observed_packet']),
      {
        samples: size / format.bytes,
        sampleRateHz: g['core:sample_rate'],
        centerFrequencyHz: center,
      },
    );
    const item = {
      id: randomUUID(),
      name: path.basename(metaFile, '.sigmf-meta'),
      created: new Date().toISOString(),
      file,
      imported: true,
      datatype: format.datatype,
      adcBits: format.bits,
      samples: size / format.bytes,
      firstSample,
      sampleRateHz: g['core:sample_rate'],
      centerFrequencyHz: center,
      ...(Number.isFinite(date)
        ? { epochMs: date - (firstSample * 1000) / g['core:sample_rate'] }
        : {}),
      config: g['airwolf:source']?.config,
      reason: 'imported',
      synthetic: g['airwolf:source']?.synthetic,
      queueDroppedSamples: g['airwolf:source']?.queueDroppedSamples ?? 0,
      packetOverflow: 0,
      packets,
    };
    await persist(item);
    takes.set(item.id, item);
    publish();
    return item.id;
  }
  async function remove(id) {
    await ready;
    get(id);
    cancelAnalysis();
    lastDecodes.delete(id);
    await fs.rm(captureDir(id), { recursive: true, force: true });
    takes.delete(id);
    publish();
  }
  return {
    list: async () => {
      await ready;
      return state();
    },
    take: async (id) => {
      await ready;
      const { file, ...item } = get(id);
      return item;
    },
    start,
    stop,
    overview,
    decode: decodeSelection,
    cancelAnalysis,
    cancelDecode: () => {
      ++decodeSequence;
      ++overviewRequests.detail;
      cancel('decode');
      cancel('detail');
    },
    frame,
    save,
    exportTo,
    open,
    remove,
    onPacket,
    onRecording,
    onMaskTrigger,
    prepareMask,
    onStatus,
    isRecording: () => Boolean(active),
    close: cancelAnalysis,
    // Quit stops unfinished exports so their temporary folders are removed.
    abortExports: async () => {
      for (const child of exports) child.kill();
      while (savesPending.size) await Promise.allSettled([...savesPending]);
    },
  };
}
module.exports = { createIqCapture, range, observationDistance };
