// IQ take helpers: native tool lookup, sample formats, sample ranges and the
// packets observed in a take.
const { nativeBinary } = require('./native-binary.cjs');
const { validatePacket } = require('./radio-packet.cjs');
const MAX_SAMPLES = 134217728;
// The IQ analysis program; GPS, LTE/NR/NB-IoT and LoRa decode with their receivers.
function executable(decoder = '') {
  const own = { gps: 'gps', lte: 'lte', nr: 'lte', nbiot: 'lte', lora: 'lora' }[decoder];
  return own
    ? nativeBinary(`airwolf-${own}-radio`, process.env[`AIRWOLF_${own.toUpperCase()}_RADIO_PATH`])
    : nativeBinary('airwolf-iq', process.env.AIRWOLF_IQ_PATH);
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
  // NB-IoT broadcasts repeat their bytes: tell occurrences apart by cell and frame.
  if (
    packet.protocol === 'nbiot' &&
    (reference.nbiotCell !== packet.nbiotCell ||
      reference.nbiotSfn !== packet.nbiotSfn ||
      reference.nbiotChannel !== packet.nbiotChannel)
  )
    return Infinity;
  // Downlink and uplink frames can carry identical bytes; keep the link apart.
  if (
    packet.protocol === 'dsrc' &&
    (reference.phy !== packet.phy || reference.dsrcSubcarrierHz !== packet.dsrcSubcarrierHz)
  )
    return Infinity;
  // A reader command and a tag reply can share bits; keep the link and kind apart.
  if (
    packet.protocol === 'rfid' &&
    (reference.phy !== packet.phy || reference.rfidKind !== packet.rfidKind)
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
module.exports = {
  MAX_SAMPLES,
  executable,
  range,
  observedPackets,
  shiftPacketRange,
  observationDistance,
  sampleFormat,
  formatArguments,
};
