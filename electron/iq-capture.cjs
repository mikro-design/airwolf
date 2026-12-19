// The IQ take library: recording takes, mask trigger takes and frame
// snapshots, selection overview/decode, SigMF export and import.
// Only metadata and bounded plot summaries cross this bridge. IQ stays in native files.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { ALL_CHANNELS_HZ, dsrcAllChannels, receiverCenterHz } = require('./dsrc-context.cjs');
const { validate } = require('./radio-config.cjs');
const { validatePacket } = require('./radio-packet.cjs');
const { claim, abandoned, publishNew, sweepExportFolders } = require('./iq-files.cjs');
const {
  MAX_SAMPLES,
  executable,
  range,
  observedPackets,
  shiftPacketRange,
  observationDistance,
  sampleFormat,
  formatArguments,
} = require('./iq-observations.cjs');
const { replayConfig, replayArguments, matchObservation } = require('./iq-replay.cjs');
const { readMetadata, exportMetadata } = require('./iq-sigmf.cjs');
function createIqCapture({ directory, radio, emit, chooseOpen, chooseSave }) {
  const takes = new Map();
  // Bytes recorded into the library (imported recordings stay where they are).
  const libraryBytes = () =>
    [...takes.values()]
      .filter((t) => !t.imported)
      .reduce((n, t) => n + t.samples * sampleFormat(t).bytes, 0);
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
      const child = execFile(
        binary,
        args.map(String),
        { timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          if (key && analyses.get(key) === child) analyses.delete(key);
          track?.delete(child);
          if (error)
            return reject(
              new Error(
                error.code === 'ENOENT'
                  ? 'Native IQ tools are missing. Rebuild or reinstall Airwolf.'
                  : stderr.trim() || error.message,
              ),
            );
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
    const bytes = libraryBytes();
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
          !!take.config.nbiotSearch,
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
        const library = libraryBytes();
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
            !!config.nbiotSearch,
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
    if (libraryBytes() + 320 * 1024 ** 2 > 2 * 1024 ** 3)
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
          : receiverCenterHz(
              p.protocol,
              p.frequencyHz,
              p.sampleRateHz,
              p.nbiotCarrierOffsetHz !== undefined,
            ),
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
    const config = replayConfig(item, settings, selectedPacket, first, end);
    validate(config);
    if (config.sampleRate * 1e6 !== item.sampleRateHz)
      throw new Error('Decoder sample rate must match the recorded IQ');
    let frequency = Math.round(config.frequency * 1e6);
    if (config.nbiotSearch) {
      // A carrier search's take: replay the selected row's own carrier.
      const selected = selectedPacket === undefined ? undefined : item.packets[selectedPacket];
      if (selected?.protocol !== 'nbiot' || selected.nbiotCarrierOffsetHz === undefined)
        throw new Error('Select an NB-IoT row to decode its carrier from this search');
      frequency += selected.nbiotCarrierOffsetHz;
    }
    const result = await native(replayArguments(item, first, end, config, frequency), 'decode');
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
      matchObservation(p, item);
    }
    result.config = config;
    lastDecodes.set(id, { first, end, result });
    return result;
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
      const decoded = lastDecodes.get(id);
      const metadata = exportMetadata(
        item,
        first,
        end,
        description,
        result.sha512,
        decoded?.first === first && decoded?.end === end ? decoded.result : undefined,
      );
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
