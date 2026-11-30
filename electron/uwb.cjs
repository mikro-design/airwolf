// IEEE 802.15.4 HRP UWB. Received only through the R&S FSW, at 998.4 MS/s
// (two samples per 499.2 MHz chip) on a narrowband channel centre.
const SAMPLE_RATE_MSPS = 998.4;
const SAMPLE_RATE_HZ = 998400000;
// Narrowband channel centres, MHz (IEEE 802.15.4 HRP UWB channel plan).
const CHANNELS = {
  0: 499.2,
  1: 3494.4,
  2: 3993.6,
  3: 4492.8,
  5: 6489.6,
  6: 6988.8,
  8: 7488,
  9: 7987.2,
  10: 8486.4,
  12: 8985.6,
  13: 9484.8,
  14: 9984,
};
const channelHz = (channel) =>
  Object.hasOwn(CHANNELS, channel) ? Math.round(CHANNELS[channel] * 1e6) : null;
function channelOf(hz) {
  for (const [channel, mhz] of Object.entries(CHANNELS))
    if (Math.round(mhz * 1e6) === hz) return Number(channel);
  return null;
}
// Captures for UWB are short and IF-power triggered: a frame is under a
// millisecond at 6.81 Mb/s, and each millisecond is 8 MB to fetch.
const CAPTURE_MS = [0.25, 1, 5];
function validate(config) {
  if (config.decoder !== 'uwb') {
    if (config.sampleRate === SAMPLE_RATE_MSPS)
      throw new Error('998.4 MS/s is for 802.15.4 HRP UWB only');
    return;
  }
  if (config.backend !== 'fsw')
    throw new Error('802.15.4 HRP UWB needs the R&S FSW: it captures 998.4 MS/s');
  if (config.sampleRate !== SAMPLE_RATE_MSPS) throw new Error('UWB requires 998.4 MS/s');
  if (channelOf(Math.round(config.frequency * 1e6)) === null)
    throw new Error('Tune to a UWB channel centre (channel 5: 6489.6 MHz, channel 9: 7987.2 MHz)');
}
function crc16(bytes, end) {
  let crc = 0;
  for (let i = 0; i < end; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return crc;
}
function crc32(bytes, end) {
  let crc = 0xffffffff;
  for (let i = 0; i < end; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}
// The receiver reports a frame only once its FCS checks out; check it again.
function fcsValid(bytes, bits) {
  const n = bytes.length;
  if (bits === 16) return n >= 2 && crc16(bytes, n - 2) === (bytes[n - 2] | (bytes[n - 1] << 8));
  if (bits === 32 && n >= 4)
    return (
      crc32(bytes, n - 4) ===
      (bytes[n - 4] | (bytes[n - 3] << 8) | (bytes[n - 2] << 16) | (bytes[n - 1] << 24)) >>> 0
    );
  return false;
}
function validatePacket(event) {
  const m = event.uwb;
  if (
    !m ||
    typeof m !== 'object' ||
    event.sampleRateHz !== SAMPLE_RATE_HZ ||
    channelHz(event.channel) !== event.frequencyHz ||
    event.integrity !== 'valid' ||
    !Number.isInteger(m.code) ||
    m.code < 1 ||
    m.code > 24 ||
    m.prfMhz !== (m.code <= 8 ? 15.6 : 62.4) ||
    ![110, 850, 6810, 27240].includes(m.rateKbps) ||
    ![110, 850, 6810].includes(m.phrRateKbps) ||
    !['0', '1', '2', '3', '4', 'long'].includes(m.sfd) ||
    typeof m.sts !== 'boolean' ||
    typeof m.ranging !== 'boolean' ||
    typeof m.phrCorrected !== 'boolean' ||
    ![16, 32].includes(m.fcsBits) ||
    !Number.isInteger(m.preambleSymbols) ||
    m.preambleSymbols < 0 ||
    m.preambleSymbols > 8192 ||
    ![16, 64, 1024, 4096].includes(m.preambleField) ||
    !Number.isInteger(m.rsCorrections) ||
    m.rsCorrections < 0 ||
    m.rsCorrections > 16 ||
    !Number.isFinite(m.cfoHz) ||
    Math.abs(m.cfoHz) > 1e6 ||
    !Number.isFinite(m.rmarkerSample) ||
    m.rmarkerSample < event.firstSample ||
    m.rmarkerSample > event.endSample ||
    !fcsValid(event.bytes, m.fcsBits)
  )
    throw new Error('Invalid UWB packet metadata');
}
module.exports = {
  SAMPLE_RATE_MSPS,
  SAMPLE_RATE_HZ,
  CHANNELS,
  CAPTURE_MS,
  channelHz,
  channelOf,
  validate,
  validatePacket,
};
