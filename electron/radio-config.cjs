// Validation of receiver settings sent by the renderer, the MCP server and IQ replay.
const iio = require('./iio.cjs');
const fsw = require('./fsw.cjs');
const uwb = require('./uwb.cjs');
const gps = require('./gps-context.cjs');
const { validateLoraSettings } = require('./lora-context.cjs');
const { validateEsbSettings } = require('./esb-context.cjs');
const { validateCustomSettings } = require('./custom-context.cjs');
const { validateDsrcSettings } = require('./dsrc-context.cjs');
const { validTuning: nrTuning, validateNrContext } = require('./nr-context.cjs');
const { validTuning: nbiotTuning } = require('./nbiot-context.cjs');
const { validTuning: rfidTuning } = require('./rfid-context.cjs');
const { DECODERS, wifiChannel } = require('./radio-channels.cjs');
function validateLteContext(context) {
  if (
    !context ||
    typeof context !== 'object' ||
    Array.isArray(context) ||
    !Number.isInteger(context.pci) ||
    context.pci < 0 ||
    context.pci > 503 ||
    ![6, 15, 25, 50, 75, 100].includes(context.prb) ||
    ![1, 2, 4].includes(context.ports) ||
    typeof context.tdd !== 'boolean' ||
    typeof context.extendedCp !== 'boolean' ||
    typeof context.phichExtended !== 'boolean' ||
    !Number.isInteger(context.phichResources) ||
    context.phichResources < 0 ||
    context.phichResources > 3 ||
    !Number.isFinite(context.cfoHz) ||
    Math.abs(context.cfoHz) > 250000
  )
    throw new Error('Invalid LTE receive context');
}
// Wideband power sweep: 1–10 non-overlapping [startMHz, stopMHz] integer
// ranges within 1–6000 MHz, no decoding. The HackRF sweeps in firmware; the
// Pluto worker retunes through the same plan itself, from 63 MHz (its LO sits
// 7.5 MHz above each tuning and reaches down to 70 MHz).
function validateSweep(config) {
  const ranges = config.sweep;
  if (
    !Array.isArray(ranges) ||
    ranges.length < 1 ||
    ranges.length > 10 ||
    ranges.some(
      (r) =>
        !Array.isArray(r) ||
        r.length !== 2 ||
        !r.every(Number.isInteger) ||
        r[0] < 1 ||
        r[1] > 6000 ||
        r[1] <= r[0],
    )
  )
    throw new Error('A sweep needs 1–10 frequency ranges within 1–6000 MHz');
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  // The firmware extends each range to whole 20 MHz steps.
  for (let i = 1; i < sorted.length; i++)
    if (
      sorted[i][0] <
      sorted[i - 1][0] + 20 * Math.ceil((sorted[i - 1][1] - sorted[i - 1][0]) / 20)
    )
      throw new Error('Sweep ranges must not overlap');
  if (config.backend === 'pluto') {
    if (sorted[0][0] < 63) throw new Error('A Pluto sweep starts at 63 MHz or above');
    if (config.iio?.gainMode !== 'manual')
      throw new Error('A Pluto sweep needs manual gain, so every tuning is measured alike');
  }
  if ((config.decoder ?? 'none') !== 'none') throw new Error('A sweep measures power only');
}
// Frequency-mask trigger: points [Hz, dB] in increasing frequency (whole
// hertz), and pre-/post-trigger margins. The receiver records around every
// spectrum window that rises above the mask.
function validateMask(config) {
  const m = config.mask;
  if (!m || typeof m !== 'object' || !Array.isArray(m.points))
    throw new Error('Invalid mask trigger');
  if (m.points.length < 2 || m.points.length > 1024) throw new Error('A mask has 2 to 1024 points');
  let last = -1;
  for (const p of m.points) {
    if (
      !Array.isArray(p) ||
      p.length !== 2 ||
      !Number.isSafeInteger(p[0]) ||
      p[0] <= last ||
      p[0] > 7e9 ||
      !Number.isFinite(p[1]) ||
      p[1] < -200 ||
      p[1] > 50
    )
      throw new Error('Invalid mask point');
    last = p[0];
  }
  for (const key of ['preMs', 'postMs'])
    if (!Number.isFinite(m[key]) || m[key] < 0 || m[key] > 250)
      throw new Error('Mask trigger margins are 0 to 250 ms');
  if (config.sweep || config.bleFollow || config.bleAuxFollow || config.blePeriodicFollow)
    throw new Error('A mask trigger needs fixed tuning: turn off following');
}
function validate(config) {
  if (!config || typeof config !== 'object') throw new Error('Invalid radio settings');
  if (config.mask !== undefined) validateMask(config);
  fsw.validate(config);
  if (config.sweep !== undefined) validateSweep(config);
  for (const key of ['amp', 'antennaPower'])
    if (config[key] !== undefined) {
      if (typeof config[key] !== 'boolean') throw new Error(`Invalid ${key} setting`);
      if (config[key] && (config.backend ?? 'hackrf') !== 'hackrf')
        throw new Error('RF amplifier and antenna power are HackRF settings');
    }
  iio.validate(config);
  if (
    !Number.isFinite(config.frequency) ||
    config.frequency < 1 ||
    config.frequency > (config.decoder === 'uwb' ? 10000 : 6000)
  )
    throw new Error('Frequency must be between 1 and 6000 MHz');
  if (config.decoder !== undefined && !DECODERS.includes(config.decoder))
    throw new Error('Unknown decoder');
  if (
    config.decoder === 'wifi' &&
    (config.sampleRate !== 20 || wifiChannel(Math.round(config.frequency * 1e6)) === null)
  )
    throw new Error('Wi-Fi requires 20 MS/s on a supported 2.4 or 5 GHz channel');
  uwb.validate(config);
  if (config.decoder !== 'uwb' && ![8, 10, 16, 20].includes(config.sampleRate))
    throw new Error('Sample rate must be 8, 10, 16, or 20 MS/s');
  if (config.decoder === 'gps' && (config.frequency !== 1575.42 || config.sampleRate !== 8))
    throw new Error('GPS L1 C/A requires 1575.420 MHz at 8 MS/s');
  if (config.gpsContext !== undefined) {
    if (config.decoder !== 'gps') throw new Error('GPS context requires GPS decoding');
    gps.acquisition(config.gpsContext);
  }
  if (config.decoder === 'lora') {
    validateLoraSettings(config.lora);
    if (config.frequency < 137 || config.frequency > 2500)
      throw new Error('LoRa requires 137–2500 MHz');
  } else if (config.lora !== undefined) throw new Error('LoRa settings require the LoRa decoder');
  if (config.decoder === 'esb') validateEsbSettings(config.esb, config.frequency);
  else if (config.esb !== undefined) throw new Error('ESB settings require the ESB decoder');
  if (config.decoder === 'dsrc') validateDsrcSettings(config);
  if (config.decoder === 'custom')
    validateCustomSettings(config.custom, config.sampleRate, config.frequency);
  else if (config.custom !== undefined)
    throw new Error('Custom format settings require the custom decoder');
  if (config.lteContext !== undefined) {
    if (config.decoder !== 'lte') throw new Error('LTE receive context requires LTE decoding');
    validateLteContext(config.lteContext);
  }
  if (
    config.decoder === 'nr' &&
    !nrTuning(Math.round(config.frequency * 1e6), config.sampleRate * 1e6)
  )
    throw new Error('5G NR requires 400–6000 MHz at 16 or 20 MS/s');
  if (
    config.decoder === 'nbiot' &&
    !nbiotTuning(Math.round(config.frequency * 1e6), config.sampleRate * 1e6)
  )
    throw new Error('NB-IoT requires a 450–2690 MHz carrier');
  if (
    config.decoder === 'rfid' &&
    !rfidTuning(Math.round(config.frequency * 1e6), config.sampleRate * 1e6)
  )
    throw new Error('UHF RFID requires a reader carrier between 840 and 960 MHz');
  if (config.nrContext !== undefined) {
    if (config.decoder !== 'nr') throw new Error('NR receive context requires NR decoding');
    validateNrContext(config.nrContext, Math.round(config.frequency * 1e6));
  }
  if (!Number.isInteger(config.lna) || config.lna < 0 || config.lna > 40 || config.lna % 8)
    throw new Error('LNA gain must be 0–40 dB in 8 dB steps');
  if (!Number.isInteger(config.vga) || config.vga < 0 || config.vga > 62 || config.vga % 2)
    throw new Error('VGA gain must be 0–62 dB in 2 dB steps');
  if (config.bleFollow !== undefined && typeof config.bleFollow !== 'boolean')
    throw new Error('Invalid BLE following mode');
  if (
    config.malformedFrames !== undefined &&
    (typeof config.malformedFrames !== 'boolean' ||
      (config.malformedFrames &&
        (!['ble', '15p4', 'zigbee'].includes(config.decoder) ||
          config.bleFollow ||
          config.bleAuxFollow ||
          config.blePeriodicFollow)))
  )
    throw new Error('Malformed-frame reception applies to BLE, 802.15.4 and Zigbee');
  if (config.blePeriodicFollow !== undefined && typeof config.blePeriodicFollow !== 'boolean')
    throw new Error('Invalid BLE periodic following mode');
  if (config.bleAuxFollow !== undefined && typeof config.bleAuxFollow !== 'boolean')
    throw new Error('Invalid BLE auxiliary following mode');
  if (
    (config.bleAuxFollow || config.blePeriodicFollow) &&
    (config.decoder !== 'ble' ||
      ![2402, 2426, 2480].includes(config.frequency) ||
      ![undefined, '1m', 'coded'].includes(config.blePhy) ||
      config.bleFollow ||
      config.bleAccessAddress !== undefined ||
      config.bleCrcInit !== undefined)
  )
    throw new Error(
      'Auxiliary following requires a primary advertising channel and cannot follow a connection',
    );
  if (
    config.bleFollow &&
    (config.decoder !== 'ble' ||
      ![2402, 2426, 2480].includes(config.frequency) ||
      (config.blePhy !== undefined && config.blePhy !== '1m'))
  )
    throw new Error('BLE following starts on an advertising channel');
  if (
    config.serial !== undefined &&
    (typeof config.serial !== 'string' || !/^[0-9a-f]{1,32}$/i.test(config.serial))
  )
    throw new Error('Invalid HackRF serial');
  if (
    config.nbiotSearch !== undefined &&
    (config.nbiotSearch !== true || config.decoder !== 'nbiot' || config.backend === 'fsw')
  )
    throw new Error('An NB-IoT carrier search needs the NB-IoT decoder on a HackRF or Pluto');
  if (
    config.bleAdvertising !== undefined &&
    (typeof config.bleAdvertising !== 'boolean' || config.decoder !== 'ble')
  )
    throw new Error('Invalid BLE advertising mode');
  const hasConnection = config.bleAccessAddress !== undefined || config.bleCrcInit !== undefined;
  if (
    config.bleDiscover !== undefined &&
    (config.bleDiscover !== true ||
      config.decoder !== 'ble' ||
      hasConnection ||
      config.bleAdvertising ||
      config.bleFollow ||
      config.bleAuxFollow ||
      config.blePeriodicFollow ||
      config.blePhy === 'coded')
  )
    throw new Error(
      'Connection discovery needs a BLE data channel, LE 1M or LE 2M, and no connection settings',
    );
  if (
    config.blePhy !== undefined &&
    (config.decoder !== 'ble' || !['1m', '2m', 'coded'].includes(config.blePhy))
  )
    throw new Error('Invalid BLE PHY');
  if (
    hasConnection &&
    (config.decoder !== 'ble' ||
      !Number.isInteger(config.bleAccessAddress) ||
      config.bleAccessAddress < 0 ||
      config.bleAccessAddress > 0xffffffff ||
      config.bleAccessAddress === 0x8e89bed6 ||
      !Number.isInteger(config.bleCrcInit) ||
      config.bleCrcInit < 0 ||
      config.bleCrcInit > 0xffffff)
  )
    throw new Error('BLE connection requires a 32-bit access address and 24-bit CRC init');
  if (config.decoder === 'ble') {
    const hz = Math.round(config.frequency * 1e6);
    if (hz < 2402000000 || hz > 2480000000 || (hz - 2402000000) % 2000000)
      throw new Error('BLE requires an RF channel center (0–39)');
    const primary = [2402000000, 2426000000, 2480000000].includes(hz);
    if (primary && config.bleDiscover)
      throw new Error('Connection discovery needs a BLE data channel (0–36)');
    if (primary || config.bleAdvertising || config.bleDiscover ? hasConnection : !hasConnection)
      throw new Error('Connection settings are required only for BLE connection data');
  }
}
module.exports = { validate, validateMask, validateSweep, validateLteContext };
