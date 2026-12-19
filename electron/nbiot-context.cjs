// SPDX-License-Identifier: BSD-3-Clause
'use strict';
// NB-IoT anchor-carrier broadcast events from the native receiver: the MIB-NB
// (BCCH-BCH-Message-NB) and SIB1-NB (BCCH-DL-SCH-Message-NB). Each MIB field
// the event repeats is checked against the bytes it describes.
const RATES = [8000000, 10000000, 16000000, 20000000];
const KEYS = [
  'nbiotChannel',
  'nbiotCell',
  'nbiotSfn',
  'nbiotSubframe',
  'nbiotPorts',
  'nbiotMode',
  'nbiotCombinedSubframes',
  'nbiotCfoHz',
  'nbiotSnrDb',
  'nbiotRsrpDb',
  'nbiotRsrqDb',
  'nbiotCarrierOffsetHz',
];
const STATUS = [
  'nbiotSyncs',
  'nbiotCells',
  'nbiotUnconfirmed',
  'nbiotSib1CrcFailures',
  'nbiotLost',
  'nbiotScans',
  'nbiotCarriers',
];
const MODES = ['inband-same-pci', 'inband-different-pci', 'guardband', 'standalone'];
// SIB1-NB transport block sizes in bytes (TS 36.213 Table 16.4.1.5.2-1).
const SIB1_BYTES = [26, 41, 55, 85];
// FDD NB-IoT bands lie within 450-2690 MHz (TS 36.101 5.5F).
function validTuning(frequencyHz, sampleRateHz) {
  return (
    Number.isSafeInteger(frequencyHz) &&
    frequencyHz >= 450000000 &&
    frequencyHz <= 2690000000 &&
    RATES.includes(sampleRateHz)
  );
}
// A carrier-search row: its carrier minus the tuning, on the search's 5 kHz
// grid within the searched span (0.4 x the sample rate less 100 kHz), and
// itself an NB-IoT frequency.
function validCarrierOffset(offsetHz, frequencyHz, sampleRateHz) {
  return (
    Number.isSafeInteger(offsetHz) &&
    offsetHz % 5000 === 0 &&
    Math.abs(offsetHz) <= 0.4 * sampleRateHz - 100000 &&
    frequencyHz + offsetHz >= 450000000 &&
    frequencyHz + offsetHz <= 2690000000
  );
}
// MIB-NB: SFN MSBs (bits 0-3) and the operation mode choice (bits 16-17).
function mibFields(bytes) {
  return { sfnHigh: bytes[0] >> 4, mode: (bytes[2] >> 6) & 3 };
}
function validateNbiotPacket(event) {
  const mib = event.nbiotChannel === 'bcch-bch';
  const fields = mib && event.bytes?.length === 5 ? mibFields(event.bytes) : undefined;
  if (
    !validTuning(event.frequencyHz, event.sampleRateHz) ||
    event.channel !== 0 ||
    !['bcch-bch', 'bcch-dl-sch'].includes(event.nbiotChannel) ||
    (mib ? !fields : !SIB1_BYTES.includes(event.bytes?.length)) ||
    !Number.isInteger(event.nbiotCell) ||
    event.nbiotCell < 0 ||
    event.nbiotCell > 503 ||
    !Number.isInteger(event.nbiotSfn) ||
    event.nbiotSfn < 0 ||
    event.nbiotSfn > 1023 ||
    (mib && event.nbiotSfn >> 6 !== fields.sfnHigh) ||
    // NPBCH in subframe 0; SIB1-NB in subframe 4 (FDD).
    event.nbiotSubframe !== (mib ? 0 : 4) ||
    ![1, 2].includes(event.nbiotPorts) ||
    !MODES.includes(event.nbiotMode) ||
    (mib && MODES[fields.mode] !== event.nbiotMode) ||
    !Number.isInteger(event.nbiotCombinedSubframes) ||
    event.nbiotCombinedSubframes < 1 ||
    event.nbiotCombinedSubframes > 128 ||
    [
      ['nbiotCfoHz', -100000, 100000],
      ['nbiotSnrDb', -50, 100],
      ['nbiotRsrpDb', -200, 50],
      ['nbiotRsrqDb', -50, 10],
    ].some(
      ([key, low, high]) =>
        event[key] !== undefined &&
        (!Number.isFinite(event[key]) || event[key] < low || event[key] > high),
    ) ||
    event.integrity !== 'valid' ||
    (event.nbiotCarrierOffsetHz !== undefined &&
      !validCarrierOffset(event.nbiotCarrierOffsetHz, event.frequencyHz, event.sampleRateHz))
  )
    throw new Error('Invalid NB-IoT radio metadata');
}
function rejectNbiotMetadata(event) {
  if (KEYS.some((k) => event[k] !== undefined))
    throw new Error('NB-IoT metadata requires NB-IoT decoding');
}
function validateNbiotStatus(event) {
  for (const key of STATUS)
    if (
      event[key] !== undefined &&
      (event.decoder !== 'nbiot' || !Number.isSafeInteger(event[key]) || event[key] < 0)
    )
      throw new Error('Invalid NB-IoT search statistics');
}
module.exports = {
  SIB1_BYTES,
  validTuning,
  validateNbiotPacket,
  rejectNbiotMetadata,
  validateNbiotStatus,
};
