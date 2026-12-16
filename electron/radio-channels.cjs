// Decoders and channel plans shared by receiver settings and native event validation.
const DECODERS = [
  'none',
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
];
function wifiChannel(hz) {
  if (hz >= 2412000000 && hz <= 2472000000 && (hz - 2412000000) % 5000000 === 0)
    return 1 + (hz - 2412000000) / 5000000;
  const channel = (hz - 5000000000) / 5000000;
  return [
    36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149,
    153, 157, 161, 165, 169, 173, 177,
  ].includes(channel)
    ? channel
    : null;
}
// BLE RF channel (0–39) to its center frequency in Hz.
function bleChannelHz(channel) {
  return channel < 37
    ? (channel < 11 ? 2404000000 : 2406000000) + 2000000 * channel
    : { 37: 2402000000, 38: 2426000000, 39: 2480000000 }[channel];
}
module.exports = { DECODERS, wifiChannel, bleChannelHz };
