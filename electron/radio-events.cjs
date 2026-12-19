// Native receiver events: per-type validation and the line-delimited JSON reader.
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const uwb = require('./uwb.cjs');
const gps = require('./gps-context.cjs');
const { periodicAddress } = require('./ble-periodic.cjs');
const { receiverCenterHz } = require('./dsrc-context.cjs');
const { validateNrStatus } = require('./nr-context.cjs');
const { validateNbiotStatus } = require('./nbiot-context.cjs');
const { DECODERS, bleChannelHz } = require('./radio-channels.cjs');
const { validatePacket } = require('./radio-packet.cjs');
function validateMaskTrigger(event, directory) {
  const ints = [
    'trigger',
    'firstSample',
    'endSample',
    'triggerFirstSample',
    'triggerEndSample',
    'frequencyHz',
  ];
  if (
    event.version !== 1 ||
    event.type !== 'mask-trigger' ||
    !ints.every((k) => Number.isSafeInteger(event[k]) && event[k] >= 0) ||
    !['levelDb', 'maskDb', 'epochMs'].every((k) => Number.isFinite(event[k])) ||
    typeof event.path !== 'string' ||
    typeof event.error !== 'string' ||
    event.error.length > 4096 ||
    event.triggerEndSample <= event.triggerFirstSample ||
    (!event.error &&
      (event.endSample <= event.firstSample ||
        event.endSample - event.firstSample > 134217728 ||
        // The receiver writes only into the folder it was given.
        path.dirname(event.path) !== directory ||
        !/^mask-\d+\.iq$/.test(path.basename(event.path))))
  )
    throw new Error('Invalid native mask trigger event');
  return event;
}
function validateSpectrum(event) {
  gps.satellites(event);
  if (
    !event ||
    event.version !== 1 ||
    event.type !== 'spectrum' ||
    event.synthetic !== false ||
    !DECODERS.includes(event.decoder) ||
    (event.decoder === 'uwb'
      ? event.sampleRateHz !== uwb.SAMPLE_RATE_HZ || uwb.channelOf(event.frequencyHz) === null
      : ![8000000, 10000000, 16000000, 20000000].includes(event.sampleRateHz)) ||
    !Number.isSafeInteger(event.frequencyHz) ||
    event.frequencyHz < 1000000 ||
    event.frequencyHz > (event.decoder === 'uwb' ? 10000000000 : 6000000000) ||
    !Array.isArray(event.bins) ||
    event.bins.length !== 2048 ||
    event.bins.some((n) => !Number.isFinite(n) || n < -120 || n > 10)
  )
    throw new Error('Invalid native spectrum event');
  if (
    event.blePhy !== undefined &&
    (event.decoder !== 'ble' ||
      !['1m', '2m', 'coded'].includes(event.blePhy) ||
      (event.blePhy === '2m' && [2402000000, 2426000000, 2480000000].includes(event.frequencyHz)))
  )
    throw new Error('Invalid spectrum BLE PHY');
  if (
    event.meanBins !== undefined &&
    (!Array.isArray(event.meanBins) ||
      event.meanBins.length !== 2048 ||
      event.meanBins.some(
        (n, i) => !Number.isFinite(n) || n < -120 || n > 10 || n > event.bins[i] + 0.02,
      ))
  )
    throw new Error('Invalid native mean spectrum');
  if (
    event.centerFrequencyHz !== undefined &&
    (!Number.isSafeInteger(event.centerFrequencyHz) ||
      event.centerFrequencyHz !==
        receiverCenterHz(
          event.decoder,
          event.frequencyHz,
          event.sampleRateHz,
          event.nbiotScans !== undefined,
        ))
  )
    throw new Error('Invalid native spectrum center');
  for (const key of [
    'time',
    'samples',
    'firstSample',
    'endSample',
    'queueDroppedSamples',
    'displaySkipped',
    'packetQueueDrops',
    'decodedFrames',
    'syncCandidates',
    'crcFailures',
  ]) {
    if (!Number.isSafeInteger(event[key]) || event[key] < 0)
      throw new Error(`Invalid native ${key}`);
  }
  if (
    (event.spectrumWindows !== undefined &&
      (!Number.isSafeInteger(event.spectrumWindows) || event.spectrumWindows < 1)) ||
    (event.spectrumHopSamples !== undefined &&
      event.spectrumHopSamples !== 1024 &&
      event.spectrumHopSamples !== 2048) ||
    event.endSample - event.firstSample !==
      2048 + ((event.spectrumWindows ?? 1) - 1) * (event.spectrumHopSamples ?? 2048) ||
    event.endSample > event.samples ||
    event.queueDroppedSamples > event.samples ||
    (event.deviceShortfalls !== undefined &&
      (!Number.isSafeInteger(event.deviceShortfalls) || event.deviceShortfalls < 0)) ||
    (event.clippedSamples !== undefined &&
      (!Number.isSafeInteger(event.clippedSamples) ||
        event.clippedSamples < 0 ||
        event.clippedSamples > event.samples)) ||
    (event.sourceGapSamples !== undefined &&
      (!Number.isSafeInteger(event.sourceGapSamples) ||
        event.sourceGapSamples < 0 ||
        event.sourceGapSamples > event.samples))
  )
    throw new Error('Invalid native sample range');
  if (
    event.deviceSerial !== undefined &&
    (typeof event.deviceSerial !== 'string' || !/^[0-9a-f]{1,32}$/i.test(event.deviceSerial))
  )
    throw new Error('Invalid spectrum device serial');
  for (const key of [
    'lteMibCandidates',
    'lteSiFrames',
    'ltePagingFrames',
    'lteSiAttempts',
    'lteSiCrcFailures',
    'lteSiInvalidBlocks',
    'lteSiQueueDrops',
  ])
    if (
      event[key] !== undefined &&
      (event.decoder !== 'lte' || !Number.isSafeInteger(event[key]) || event[key] < 0)
    )
      throw new Error('Invalid LTE system-information statistics');
  if (
    (event.lteBandwidthLimited !== undefined &&
      (event.decoder !== 'lte' || typeof event.lteBandwidthLimited !== 'boolean')) ||
    (event.lteRequiredSampleRateHz !== undefined &&
      (event.decoder !== 'lte' ||
        ![0, 8000000, 10000000, 16000000, 20000000].includes(event.lteRequiredSampleRateHz))) ||
    (event.lteBandwidthLimited && !(event.lteRequiredSampleRateHz > event.sampleRateHz))
  )
    throw new Error('Invalid LTE receive bandwidth status');
  validateNrStatus(event);
  validateNbiotStatus(event);
  for (const key of ['wifiUnsupportedFrames', 'wifiUndecodedFrames'])
    if (
      event[key] !== undefined &&
      (event.decoder !== 'wifi' || !Number.isSafeInteger(event[key]) || event[key] < 0)
    )
      throw new Error('Invalid Wi-Fi reception statistics');
  return event;
}
function validateFollow(event) {
  if (
    !event ||
    event.version !== 1 ||
    event.type !== 'follow' ||
    event.synthetic !== false ||
    !['waiting', 'acquiring', 'tracking', 'lost', 'stopped'].includes(event.state) ||
    typeof event.message !== 'string' ||
    event.message.length > 256
  )
    throw new Error('Invalid native follow status');
  for (const key of [
    'channel',
    'frequencyHz',
    'accessAddress',
    'crcInit',
    'intervalUs',
    'clockUncertaintyUs',
    'retunes',
    'skippedEvents',
    'verifiedEvents',
  ])
    if (!Number.isSafeInteger(event[key]) || event[key] < 0)
      throw new Error('Invalid follow metadata');
  for (const key of ['queueDroppedSamples', 'packetQueueDrops', 'ambiguousPackets'])
    if (event[key] !== undefined && (!Number.isSafeInteger(event[key]) || event[key] < 0))
      throw new Error('Invalid follow metadata');
  const ch = event.channel;
  const hz = bleChannelHz(ch);
  if (
    ch > 39 ||
    event.frequencyHz !== hz ||
    event.accessAddress > 0xffffffff ||
    event.crcInit > 0xffffff ||
    event.intervalUs > 4000000 ||
    (event.phy !== undefined &&
      (!['1m', '2m', 'coded'].includes(event.phy) ||
        (event.channel >= 37 && event.phy !== '1m'))) ||
    (event.state === 'tracking' && event.verifiedEvents < 2)
  )
    throw new Error('Inconsistent follow status');
  return event;
}
function validateAuxFollow(event) {
  if (
    !event ||
    event.version !== 1 ||
    event.type !== 'aux-follow' ||
    event.synthetic !== false ||
    !['waiting', 'scheduled', 'receiving', 'stopped'].includes(event.state) ||
    typeof event.message !== 'string' ||
    event.message.length > 256 ||
    !['1m', '2m', 'coded'].includes(event.phy)
  )
    throw new Error('Invalid native auxiliary following status');
  for (const key of [
    'channel',
    'frequencyHz',
    'observedPointers',
    'verifiedPackets',
    'skippedLate',
    'missedWindows',
    'rejectedPointers',
    'retunes',
  ])
    if (!Number.isSafeInteger(event[key]) || event[key] < 0)
      throw new Error('Invalid auxiliary following metadata');
  const ch = event.channel;
  const frequency = bleChannelHz(ch);
  if (ch > 39 || event.frequencyHz !== frequency || (ch >= 37 && event.phy === '2m'))
    throw new Error('Inconsistent auxiliary following tuning');
  return event;
}
function validatePeriodicFollow(event) {
  if (
    !event ||
    event.version !== 1 ||
    event.type !== 'periodic-follow' ||
    event.synthetic !== false ||
    !['waiting', 'acquiring', 'tracking', 'lost', 'stopped'].includes(event.state) ||
    typeof event.message !== 'string' ||
    event.message.length > 256 ||
    !['1m', '2m', 'coded'].includes(event.phy)
  )
    throw new Error('Invalid native periodic following status');
  for (const key of [
    'channel',
    'frequencyHz',
    'intervalUs',
    'accessAddress',
    'crcInit',
    'verifiedEvents',
    'verifiedChains',
    'missedWindows',
    'skippedWindows',
    'rejectedPackets',
    'ambiguousPackets',
    'skippedChains',
    'retunes',
  ])
    if (!Number.isSafeInteger(event[key]) || event[key] < 0)
      throw new Error('Invalid periodic following metadata');
  const ch = event.channel,
    hz = bleChannelHz(ch);
  if (
    ch > 39 ||
    event.frequencyHz !== hz ||
    (ch >= 37 && event.phy === '2m') ||
    event.accessAddress > 0xffffffff ||
    event.crcInit > 0xffffff ||
    event.intervalUs > 81918750 ||
    (event.intervalUs && (event.intervalUs < 7500 || event.intervalUs % 1250)) ||
    (event.event !== undefined &&
      (!Number.isInteger(event.event) || event.event < 0 || event.event > 65535 || ch > 36)) ||
    (event.state === 'tracking' && event.verifiedEvents < 2) ||
    (['acquiring', 'tracking'].includes(event.state) &&
      (!event.intervalUs ||
        !periodicAddress([
          event.accessAddress & 255,
          (event.accessAddress >>> 8) & 255,
          (event.accessAddress >>> 16) & 255,
          event.accessAddress >>> 24,
        ])))
  )
    throw new Error('Inconsistent periodic following status');
  return event;
}
function validateRecording(event) {
  if (
    event.version !== 1 ||
    event.type !== 'iq-recording' ||
    !['limit', 'stopped', 'gap'].includes(event.reason) ||
    typeof event.synthetic !== 'boolean' ||
    typeof event.error !== 'string' ||
    event.error.length > 4096
  )
    throw new Error('Invalid native IQ recording event');
  for (const key of ['firstSample', 'endSample', 'samples', 'queueDroppedSamples'])
    if (!Number.isSafeInteger(event[key]) || event[key] < 0)
      throw new Error('Invalid IQ recording sample range');
  if (
    event.deviceShortfalls !== undefined &&
    (!Number.isSafeInteger(event.deviceShortfalls) || event.deviceShortfalls < 0)
  )
    throw new Error('Invalid IQ recording device shortfall count');
  if (!Number.isFinite(event.epochMs) || event.epochMs < 0 || event.epochMs > 8640000000000000)
    throw new Error('Invalid IQ recording timestamp');
  if (event.endSample - event.firstSample !== event.samples || event.samples > 134217728)
    throw new Error('Inconsistent IQ recording sample range');
  return event;
}
function validateRetained(event) {
  if (event.version !== 1 || event.type !== 'iq-retained')
    throw new Error('Invalid native retention state');
  return event;
}
function validateSnapshot(event) {
  if (
    event.version !== 1 ||
    event.type !== 'iq-snapshot' ||
    typeof event.error !== 'string' ||
    event.error.length > 4096 ||
    !['request', 'firstSample', 'endSample'].every(
      (k) => Number.isSafeInteger(event[k]) && event[k] >= 0,
    ) ||
    event.request < 1 ||
    event.endSample < event.firstSample ||
    event.endSample - event.firstSample > 83886080 ||
    (!event.error && event.endSample === event.firstSample)
  )
    throw new Error('Invalid native IQ snapshot event');
  return event;
}
const base64 = /^[A-Za-z0-9+/]*={0,2}$/;
function validateSweepEvent(event) {
  if (
    event.version !== 1 ||
    !Number.isFinite(event.time) ||
    // A Pluto (stepped, gainDb) or FSW (referenceLevelDbm) frame can arrive
    // before its first pass completes.
    !Number.isInteger(event.passes) ||
    event.passes < (event.gainDb === undefined && event.referenceLevelDbm === undefined ? 1 : 0) ||
    (event.gainDb !== undefined && !Number.isFinite(event.gainDb)) ||
    (event.referenceLevelDbm !== undefined &&
      (!Number.isFinite(event.referenceLevelDbm) ||
        !Number.isFinite(event.rbwHz) ||
        event.rbwHz <= 0)) ||
    !Number.isFinite(event.binHz) ||
    event.binHz <= 0 ||
    !Array.isArray(event.ranges) ||
    event.ranges.length < 1 ||
    event.ranges.length > 10 ||
    event.ranges.some(
      (r) =>
        !r ||
        typeof r !== 'object' ||
        !Number.isFinite(r.startHz) ||
        !Number.isFinite(r.stopHz) ||
        !Number.isInteger(r.bins) ||
        r.bins < 1 ||
        typeof r.peak !== 'string' ||
        typeof r.mean !== 'string' ||
        r.peak.length !== 4 * Math.ceil(r.bins / 3) ||
        r.mean.length !== r.peak.length ||
        // The window decodes them with atob, which throws on anything else.
        !base64.test(r.peak) ||
        !base64.test(r.mean),
    )
  )
    throw new Error('Invalid native sweep event');
  return event;
}
// A sweep frame carries one byte per 39 kHz bin, so a multi-band frame is
// larger than any other event; it alone may use up to 2 MiB.
const sweepPrefix = '{"version":1,"type":"sweep"';
const lineLimit = (line) => (line.startsWith(sweepPrefix) ? 2097152 : 65536);
const tooLarge = (line) =>
  new Error(
    line.startsWith(sweepPrefix)
      ? 'Native sweep event exceeds 2 MiB'
      : 'Native event exceeds 64 KiB',
  );
// This parses low-rate event messages only. No IQ samples or DSP enter Node/Electron.
// Without onInvalid any malformed or out-of-bounds event throws. With it (the
// live receiver), one such event is dropped and reported with the running
// count instead of stopping reception; ten in a row mean the stream itself is
// broken and still throw. Errors raised by onEvent, and oversized lines,
// always throw.
const invalidEventRun = 10;
function eventReader(onEvent, onInvalid) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let invalid = 0,
    run = 0;
  const parse = (line) => {
    const event = JSON.parse(line);
    return event.type === 'packet'
      ? validatePacket(event)
      : event.type === 'follow'
        ? validateFollow(event)
        : event.type === 'periodic-follow'
          ? validatePeriodicFollow(event)
          : event.type === 'aux-follow'
            ? validateAuxFollow(event)
            : event.type === 'iq-retained'
              ? validateRetained(event)
              : event.type === 'iq-snapshot'
                ? validateSnapshot(event)
                : event.type === 'iq-recording'
                  ? validateRecording(event)
                  : event.type === 'mask-trigger'
                    ? event
                    : event.type === 'sweep'
                      ? validateSweepEvent(event)
                      : validateSpectrum(event);
  };
  return (chunk) => {
    pending += decoder.write(chunk);
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end);
      if (end > lineLimit(line)) throw tooLarge(line);
      pending = pending.slice(end + 1);
      if (line.trim()) {
        let event;
        try {
          event = parse(line);
        } catch (error) {
          if (!onInvalid) throw error;
          ++invalid;
          if (++run >= invalidEventRun)
            throw new Error(`${run} consecutive invalid native events; last: ${error.message}`, {
              cause: error,
            });
          onInvalid(error, invalid);
          continue;
        }
        run = 0;
        onEvent(event);
      }
    }
    if (pending.length > lineLimit(pending)) throw tooLarge(pending);
  };
}
module.exports = {
  eventReader,
  validateSpectrum,
  validateFollow,
  validateAuxFollow,
  validatePeriodicFollow,
  validateRecording,
  validateMaskTrigger,
  validateSweepEvent,
};
