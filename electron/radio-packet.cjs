// Validation of native packet events: every field the renderer and IQ library trust.
const uwb = require('./uwb.cjs');
const gps = require('./gps-context.cjs');
const { validateWifi } = require('./wifi-context.cjs');
const { periodicAddress, periodicCte } = require('./ble-periodic.cjs');
const { loraContext, loraPayloadCrc, loraBeaconValid } = require('./lora-context.cjs');
const { validateEsbPacket } = require('./esb-context.cjs');
const { validateCustomPacket } = require('./custom-context.cjs');
const { validateDsrcPacket } = require('./dsrc-context.cjs');
const { validTuning: nrTuning, validateNrPacket, rejectNrMetadata } = require('./nr-context.cjs');
const {
  SIB1_BYTES: NBIOT_SIB1_BYTES,
  validTuning: nbiotTuning,
  validateNbiotPacket,
  rejectNbiotMetadata,
} = require('./nbiot-context.cjs');
const {
  validTuning: rfidTuning,
  validateRfidPacket,
  rejectRfidMetadata,
} = require('./rfid-context.cjs');
const { wifiChannel, bleChannelHz } = require('./radio-channels.cjs');
const { validateLteContext } = require('./radio-config.cjs');
function validatePacket(event) {
  if (event?.iqToken !== undefined && (!Number.isSafeInteger(event.iqToken) || event.iqToken < 1))
    throw new Error('Invalid native IQ token');
  // A frame's own mean power over its samples, dBFS (see native power_track.hpp).
  if (
    event?.levelDb !== undefined &&
    (!Number.isFinite(event.levelDb) || event.levelDb < -140 || event.levelDb > 20)
  )
    throw new Error('Invalid native frame level');
  if (
    !event ||
    event.version !== 1 ||
    event.type !== 'packet' ||
    event.synthetic !== false ||
    ![
      'ble',
      'zigbee',
      '15p4',
      'enocean',
      'enocean2',
      'wifi',
      'lte',
      'nr',
      'nbiot',
      'lora',
      'gps',
      'esb',
      'dsrc',
      'rfid',
      'custom',
      'uwb',
    ].includes(event.protocol)
  )
    throw new Error('Invalid native packet event');
  if (
    !Array.isArray(event.bytes) ||
    event.bytes.length <
      (event.protocol === 'lora'
        ? 0
        : event.protocol === 'custom' || event.protocol === 'rfid'
          ? 1
          : event.protocol === 'esb' || event.protocol === 'dsrc'
            ? 6
            : event.protocol === 'lte'
              ? ['bcch-dl-sch', 'pcch'].includes(event.lteChannel)
                ? 1
                : 3
              : event.protocol === 'nr'
                ? 3
                : event.protocol === 'nbiot'
                  ? 5
                  : event.protocol === 'enocean2'
                    ? 2
                    : ['zigbee', '15p4'].includes(event.protocol) && event.malformed !== undefined
                      ? 2
                      : ['wifi', 'zigbee', '15p4'].includes(event.protocol)
                        ? 4
                        : 5) ||
    event.bytes.length >
      (event.protocol === 'lora'
        ? 255
        : event.protocol === 'custom'
          ? 259
          : event.protocol === 'esb'
            ? 41
            : event.protocol === 'rfid'
              ? 522
              : event.protocol === 'dsrc'
                ? 256
                : event.protocol === 'lte'
                  ? 4096
                  : event.protocol === 'nr'
                    ? 3
                    : event.protocol === 'nbiot'
                      ? Math.max(...NBIOT_SIB1_BYTES)
                      : event.protocol === 'wifi'
                        ? 8191
                        : event.protocol === 'enocean2'
                          ? 256
                          : event.protocol === 'ble'
                            ? 265
                            : 127) ||
    event.bytes.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  )
    throw new Error('Invalid native packet bytes');
  for (const key of ['frequencyHz', 'sampleRateHz', 'firstSample', 'endSample', 'channel'])
    if (!Number.isSafeInteger(event[key]) || event[key] < 0)
      throw new Error('Invalid packet metadata');
  if (!Number.isFinite(event.time) || event.time < 0 || event.endSample <= event.firstSample)
    throw new Error('Invalid packet time');
  if (event.protocol === 'gps') gps.packet(event);
  const expectedFrequency =
    event.protocol === 'uwb'
      ? (uwb.channelHz(event.channel) ?? 0)
      : event.protocol === 'gps'
        ? 1575420000
        : event.protocol === 'dsrc'
          ? ({ 1: 5797500000, 2: 5802500000, 3: 5807500000, 4: 5812500000 }[event.channel] ?? 0)
          : event.protocol === 'esb'
            ? event.channel <= 125
              ? 2400000000 + 1000000 * event.channel
              : 0
            : event.protocol === 'custom'
              ? event.frequencyHz >= 1000000 && event.frequencyHz <= 6000000000
                ? event.frequencyHz
                : 0
              : event.protocol === 'lora'
                ? event.frequencyHz >= 137000000 &&
                  event.frequencyHz <= 2500000000 &&
                  event.channel === 0
                  ? event.frequencyHz
                  : 0
                : event.protocol === 'lte'
                  ? event.frequencyHz >= 450000000 &&
                    event.frequencyHz <= 6000000000 &&
                    event.channel === 0
                    ? event.frequencyHz
                    : 0
                  : event.protocol === 'nr'
                    ? nrTuning(event.frequencyHz, event.sampleRateHz) && event.channel === 0
                      ? event.frequencyHz
                      : 0
                    : event.protocol === 'nbiot'
                      ? nbiotTuning(event.frequencyHz, event.sampleRateHz) && event.channel === 0
                        ? event.frequencyHz
                        : 0
                      : event.protocol === 'rfid'
                        ? rfidTuning(event.frequencyHz, event.sampleRateHz) && event.channel === 0
                          ? event.frequencyHz
                          : 0
                        : event.protocol === 'wifi'
                          ? wifiChannel(event.frequencyHz) === event.channel
                            ? event.frequencyHz
                            : 0
                          : event.protocol === 'enocean2'
                            ? event.channel === 0 &&
                              [902875000, 928350000].includes(event.frequencyHz)
                              ? event.frequencyHz
                              : 0
                            : event.protocol === 'enocean'
                              ? event.channel === 0
                                ? 868300000
                                : 0
                              : event.protocol === 'ble'
                                ? bleChannelHz(event.channel)
                                : event.channel >= 11 && event.channel <= 26
                                  ? 2405000000 + (event.channel - 11) * 5000000
                                  : 0;
  if (event.bleCteUs !== undefined || event.bleCteComplete !== undefined) {
    if (
      event.protocol !== 'ble' ||
      !['1m', '2m'].includes(event.phy) ||
      event.channel > 36 ||
      !Number.isInteger(event.bleCteUs) ||
      event.bleCteUs < 16 ||
      event.bleCteUs > 160 ||
      event.bleCteUs % 8 ||
      typeof event.bleCteComplete !== 'boolean' ||
      event.bytes.length < 10 ||
      (event.bleRole === 'periodic-advertising'
        ? periodicCte(event.bytes) !== event.bleCteUs
        : !(event.bytes[4] & 0x20) ||
          event.bytes[5] + 10 !== event.bytes.length ||
          (event.bytes[6] & 31) * 8 !== event.bleCteUs ||
          event.bytes[6] & 0x20 ||
          event.bytes[6] >> 6 === 3) ||
      event.bytes.slice(0, 4).join(',') === '214,190,137,142'
    )
      throw new Error('Invalid BLE CTE sample coverage');
  }
  if (event.protocol === 'lora') {
    loraContext({ lora: event.lora, frequency: event.frequencyHz / 1e6 });
    // An empty payload is published only with its explicit header's PHY CRC.
    if (!event.bytes.length && (!event.lora.crcPresent || event.lora.implicitHeader))
      throw new Error('Invalid LoRa payload length');
    if (
      event.loraReplayEndSample !== undefined &&
      (!Number.isSafeInteger(event.loraReplayEndSample) ||
        event.loraReplayEndSample < event.endSample ||
        event.loraReplayEndSample - event.endSample >
          Math.ceil(
            (2 * (1 << event.lora.spreadingFactor) * event.sampleRateHz) / event.lora.bandwidth,
          ) +
            Math.ceil(event.sampleRateHz / 10000))
    )
      throw new Error('Invalid LoRa replay context');
    const metadata = event.lora;
    if (
      metadata.implicitHeader && !metadata.crcPresent
        ? event.integrity !==
          (loraBeaconValid(event.bytes, metadata.spreadingFactor) ? 'valid' : 'invalid')
        : metadata.crcPresent
          ? metadata.crcCalculated !== loraPayloadCrc(event.bytes) ||
            event.integrity !==
              (metadata.crcReceived === metadata.crcCalculated ? 'valid' : 'invalid')
          : event.integrity !== 'unchecked'
    )
      throw new Error('Invalid LoRa CRC result');
  } else if (event.lora !== undefined || event.loraReplayEndSample !== undefined)
    throw new Error('LoRa metadata requires LoRa decoding');
  if (event.protocol === 'nr') validateNrPacket(event);
  else rejectNrMetadata(event);
  if (event.protocol === 'nbiot') validateNbiotPacket(event);
  else rejectNbiotMetadata(event);
  if (event.protocol === 'rfid') validateRfidPacket(event);
  else rejectRfidMetadata(event);
  if (event.protocol === 'dsrc') validateDsrcPacket(event);
  else if (event.dsrcSubcarrierHz !== undefined)
    throw new Error('DSRC metadata requires DSRC decoding');
  if (event.protocol === 'esb') validateEsbPacket(event);
  else if (event.esbAddressWidth !== undefined || event.esbCrcBytes !== undefined)
    throw new Error('ESB metadata requires ESB decoding');
  if (event.protocol === 'custom') validateCustomPacket(event);
  else if (event.customSyncErrors !== undefined)
    throw new Error('Custom-format metadata requires the custom decoder');
  if (event.protocol === 'uwb') uwb.validatePacket(event);
  else if (event.uwb !== undefined) throw new Error('UWB metadata requires UWB decoding');
  if (event.protocol === 'wifi') {
    validateWifi(event);
  } else if (
    event.wifiHt !== undefined ||
    event.wifiPhy !== undefined ||
    event.wifiPreamble !== undefined ||
    event.wifiRateMbps !== undefined
  )
    throw new Error('Wi-Fi PHY metadata requires Wi-Fi decoding');
  if (
    event.protocol === 'lte' &&
    ((event.lteChannel !== undefined &&
      !['bcch-bch', 'bcch-dl-sch', 'pcch'].includes(event.lteChannel)) ||
      (!['bcch-dl-sch', 'pcch'].includes(event.lteChannel) && event.bytes.length !== 3) ||
      (['bcch-dl-sch', 'pcch'].includes(event.lteChannel) &&
        (!Number.isInteger(event.lteSubframe) || event.lteSubframe < 0 || event.lteSubframe > 9)) ||
      (event.lteSubframe !== undefined &&
        (!Number.isInteger(event.lteSubframe) || event.lteSubframe < 0 || event.lteSubframe > 9)) ||
      (event.lteMcs !== undefined &&
        (!Number.isInteger(event.lteMcs) || event.lteMcs < 0 || event.lteMcs > 31)) ||
      (event.lteRv !== undefined &&
        (!Number.isInteger(event.lteRv) || event.lteRv < 0 || event.lteRv > 3)) ||
      [
        ['lteSnrDb', -50, 100],
        ['lteRsrpDb', -200, 50],
        ['lteRsrqDb', -60, 20],
      ].some(
        ([key, low, high]) =>
          event[key] !== undefined &&
          (!Number.isFinite(event[key]) || event[key] < low || event[key] > high),
      ) ||
      !Number.isInteger(event.ltePci) ||
      event.ltePci < 0 ||
      event.ltePci > 503 ||
      ![6, 15, 25, 50, 75, 100].includes(event.ltePrb) ||
      ![1, 2, 4].includes(event.ltePorts) ||
      !Number.isInteger(event.lteSfn) ||
      event.lteSfn < 0 ||
      event.lteSfn > 1023 ||
      typeof event.lteTdd !== 'boolean' ||
      event.integrity !== 'valid')
  )
    throw new Error('Invalid LTE radio metadata');
  if (
    (event.lteChannel === 'pcch' && event.lteRnti !== 65534) ||
    (event.lteRnti !== undefined &&
      (event.protocol !== 'lte' ||
        !['bcch-dl-sch', 'pcch'].includes(event.lteChannel) ||
        event.lteRnti !== (event.lteChannel === 'pcch' ? 65534 : 65535)))
  )
    throw new Error('Invalid LTE transport RNTI');
  if (event.lteTransportFirstSample !== undefined || event.lteTransportEndSample !== undefined) {
    if (
      event.protocol !== 'lte' ||
      !['bcch-dl-sch', 'pcch'].includes(event.lteChannel) ||
      !Number.isSafeInteger(event.lteTransportFirstSample) ||
      !Number.isSafeInteger(event.lteTransportEndSample) ||
      event.lteTransportFirstSample < event.firstSample ||
      event.lteTransportFirstSample >= event.lteTransportEndSample ||
      event.lteTransportEndSample > event.endSample
    )
      throw new Error('Invalid LTE transport interval');
  }
  if (event.lteContext !== undefined) {
    validateLteContext(event.lteContext);
    if (
      event.protocol !== 'lte' ||
      event.lteContext.pci !== event.ltePci ||
      event.lteContext.prb !== event.ltePrb ||
      event.lteContext.ports !== event.ltePorts ||
      event.lteContext.tdd !== event.lteTdd
    )
      throw new Error('LTE receive context disagrees with packet metadata');
  }
  if (event.protocol === 'enocean' && (event.bytes.length < 6 || event.bytes.length > 21))
    throw new Error('Invalid ERP1 packet length');
  if (
    event.bleAuxType !== undefined &&
    (event.protocol !== 'ble' ||
      event.channel >= 37 ||
      (event.bleRole === 'periodic-advertising'
        ? !['aux-sync', 'aux-chain'].includes(event.bleAuxType)
        : !['aux-adv', 'aux-chain'].includes(event.bleAuxType) ||
          event.bytes.slice(0, 4).join(',') !== '214,190,137,142') ||
      (event.bytes[4] & 15) !== 7)
  )
    throw new Error('Invalid captured BLE auxiliary subtype');
  // The PHY's value is checked per protocol below; its type before any use.
  if (event.phy !== undefined && typeof event.phy !== 'string')
    throw new Error('Invalid native packet PHY');
  if (
    event.bleRole !== undefined &&
    (event.protocol !== 'ble' ||
      event.bleRole !== 'periodic-advertising' ||
      event.channel > 36 ||
      event.bytes[4] !== 7 ||
      event.bytes[5] < 1 ||
      !periodicAddress(event.bytes, event.phy?.startsWith('coded')) ||
      event.bleDirection !== undefined ||
      event.connectionEvent !== undefined)
  )
    throw new Error('Invalid periodic advertising role');
  if (event.protocol === 'ble') {
    const periodic = event.bleRole === 'periodic-advertising';
    const advertising = event.bytes.slice(0, 4).join(',') === '214,190,137,142',
      data = !advertising && !periodic;
    if (
      event.bytes.length < 9 ||
      (event.channel >= 37 && data) ||
      event.bytes[5] + 9 + (data && event.bytes[4] & 0x20 ? 1 : 0) !== event.bytes.length
    )
      throw new Error('Invalid BLE packet layout');
    if (
      (data || periodic || event.crcInit !== undefined) &&
      (!Number.isInteger(event.crcInit) ||
        event.crcInit < 0 ||
        event.crcInit > 0xffffff ||
        (advertising && event.crcInit !== 0x555555))
    )
      throw new Error('Invalid BLE CRC init');
    if (
      event.phy !== undefined &&
      (!['1m', '2m', 'coded-s2', 'coded-s8'].includes(event.phy) ||
        (data && event.phy.startsWith('coded') && event.bytes[4] & 0x20))
    )
      throw new Error('Invalid BLE packet PHY');
    if (
      event.fecErrors !== undefined &&
      (!Number.isSafeInteger(event.fecErrors) ||
        event.fecErrors < 0 ||
        event.fecErrors > 17000 ||
        (!event.phy?.startsWith('coded') && event.fecErrors !== 0))
    )
      throw new Error('Invalid BLE FEC metric');
    if (
      event.bleDiscovered !== undefined &&
      (event.bleDiscovered !== true || !data || event.channel >= 37 || periodic)
    )
      throw new Error('Invalid BLE discovery flag');
    if (
      event.bleDirection !== undefined &&
      (event.channel >= 37 ||
        !['central-to-peripheral', 'peripheral-to-central'].includes(event.bleDirection))
    )
      throw new Error('Invalid BLE direction');
  }
  if (
    event.protocol === 'enocean2' &&
    (event.bytes[0] === 0 || event.bytes[0] + 1 !== event.bytes.length)
  )
    throw new Error('Invalid ERP2 packet length');
  if (
    event.frequencyHz !== expectedFrequency ||
    (event.protocol === 'uwb'
      ? event.sampleRateHz !== uwb.SAMPLE_RATE_HZ
      : ![8000000, 10000000, 16000000, 20000000].includes(event.sampleRateHz))
  )
    throw new Error('Invalid packet channel');
  for (const key of ['captureEpoch', 'timeUncertaintyUs', 'connectionEvent', 'periodicEvent'])
    if (event[key] !== undefined && (!Number.isSafeInteger(event[key]) || event[key] < 0))
      throw new Error('Invalid packet epoch metadata');
  if (
    event.periodicEvent !== undefined &&
    (event.bleRole !== 'periodic-advertising' ||
      event.periodicEvent > 65535 ||
      !['aux-sync', 'aux-chain'].includes(event.bleAuxType))
  )
    throw new Error('Invalid periodic advertising event');
  if (
    event.connectionEvent !== undefined &&
    (event.connectionEvent > 65535 ||
      !event.captureEpoch ||
      event.protocol !== 'ble' ||
      event.channel >= 37)
  )
    throw new Error('Invalid BLE connection event');
  if (
    event.deviceSerial !== undefined &&
    (typeof event.deviceSerial !== 'string' || !/^[0-9a-f]{1,32}$/i.test(event.deviceSerial))
  )
    throw new Error('Invalid packet device serial');
  if (
    event.malformed !== undefined &&
    (!['ble', '15p4', 'zigbee'].includes(event.protocol) ||
      typeof event.malformed !== 'string' ||
      !event.malformed ||
      event.malformed.length > 64 ||
      event.bleRole !== undefined)
  )
    throw new Error('Invalid malformed-frame reason');
  return event;
}
module.exports = { validatePacket };
