// Native receiver executables and their command lines, per backend.
const { nativeBinary } = require('./native-binary.cjs');
const fsw = require('./fsw.cjs');
const { loraArguments } = require('./lora-context.cjs');
const { esbArguments } = require('./esb-context.cjs');
const { customArguments } = require('./custom-context.cjs');
// The receiver program for a decoder; GPS, LTE/NR/NB-IoT and LoRa have their own.
function executable(decoder) {
  const own = { gps: 'gps', lte: 'lte', nr: 'lte', nbiot: 'lte', lora: 'lora' }[decoder];
  if (own)
    return nativeBinary(
      `airwolf-${own}-radio`,
      process.env[`AIRWOLF_${own.toUpperCase()}_RADIO_PATH`],
    );
  // AIRFRAME_RADIO_PATH: the previous app name.
  return nativeBinary(
    'airwolf-radio',
    process.env.AIRWOLF_RADIO_PATH || process.env.AIRFRAME_RADIO_PATH,
  );
}
function maskArguments(config, directory) {
  if (!config.mask) return [];
  if (typeof directory !== 'string' || !directory)
    throw new Error('No folder for mask trigger takes');
  const samples = (ms) => String(Math.round((ms / 1000) * config.sampleRate * 1e6));
  return [
    '--mask',
    config.mask.points.map(([hz, db]) => `${hz}:${db.toFixed(2)}`).join(','),
    '--mask-dir',
    directory,
    '--mask-pre-samples',
    samples(config.mask.preMs),
    '--mask-post-samples',
    samples(config.mask.postMs),
  ];
}
// Wideband power survey: the firmware sweeps, the host only reports power.
// HackRF front end: +14 dB RF amp, 3.3 V bias for active antennas. Off unless asked.
function frontEnd(config) {
  return [...(config.amp ? ['--amp'] : []), ...(config.antennaPower ? ['--antenna-power'] : [])];
}
function sweepArguments(config) {
  if (config.backend === 'fsw') return fsw.sweepArguments(config);
  if (config.backend === 'pluto')
    return [
      '--uri',
      config.iio.uri,
      '--channel',
      String(config.iio.channel),
      '--gain',
      String(config.iio.gain),
      '--gain-mode',
      'manual',
      '--sweep',
      config.sweep.map(([low, high]) => `${low}:${high}`).join(','),
      '--stop-on-stdin-eof',
    ];
  return [
    '--sweep',
    config.sweep.map(([low, high]) => `${low}:${high}`).join(','),
    '--lna',
    String(config.lna),
    '--vga',
    String(config.vga),
    ...frontEnd(config),
    '--stop-on-stdin-eof',
    ...(config.serial !== undefined ? ['--serial', config.serial] : []),
  ];
}
function receiverArguments(config, recording, maskDirectory) {
  const args = [
    '--frequency',
    String(Math.round(config.frequency * 1e6)),
    '--sample-rate',
    String(Math.round(config.sampleRate * 1e6)),
    ...(config.backend === 'fsw'
      ? fsw.arguments(config)
      : config.backend === 'pluto'
        ? [
            '--live',
            '--uri',
            config.iio.uri,
            '--channel',
            String(config.iio.channel),
            '--gain',
            String(config.iio.gain),
            '--gain-mode',
            config.iio.gainMode,
            '--bandwidth',
            String(
              config.iio.bandwidth ||
                Math.min(20000000, config.sampleRate * 1e6 * (config.sampleRate <= 10 ? 0.875 : 1)),
            ),
          ]
        : ['--lna', String(config.lna), '--vga', String(config.vga), ...frontEnd(config)]),
    '--decoder',
    config.decoder ?? 'none',
    '--stop-on-stdin-eof',
  ];
  if (!recording) args.push('--retain-iq');
  if (config.serial !== undefined) args.push('--serial', config.serial);
  if (config.bleAccessAddress !== undefined)
    args.push(
      '--ble-access-address',
      String(config.bleAccessAddress),
      '--ble-crc-init',
      String(config.bleCrcInit),
    );
  if (config.decoder === 'lora') {
    const values = loraArguments(config.lora),
      names = [
        '--lora-bandwidth',
        '--lora-sf',
        '--lora-sync',
        '--lora-inverted',
        '--lora-version',
        '--lora-beacon',
      ];
    names.forEach((name, i) => args.push(name, String(values[i])));
  }
  if (config.decoder === 'esb') args.push(...esbArguments(config.esb));
  if (config.decoder === 'custom') args.push(...customArguments(config.custom));
  if (config.bleAdvertising) args.push('--ble-advertising');
  if (config.nbiotSearch) args.push('--nbiot-search');
  if (config.bleDiscover) args.push('--ble-discover');
  if (config.blePhy !== undefined) args.push('--ble-phy', config.blePhy);
  if (config.bleFollow) args.push('--ble-follow');
  if (config.malformedFrames) args.push('--malformed-frames');
  if (config.blePeriodicFollow) args.push('--ble-periodic-follow');
  else if (config.bleAuxFollow) args.push('--ble-aux-follow');
  if (recording) {
    if (
      typeof recording.path !== 'string' ||
      !Number.isSafeInteger(recording.samples) ||
      recording.samples < 1 ||
      recording.samples > 134217728 ||
      config.bleFollow ||
      config.bleAuxFollow ||
      config.blePeriodicFollow
    )
      throw new Error('Invalid IQ recording request');
    args.push('--record-iq', recording.path, '--record-samples', String(recording.samples));
  }
  if (config.mask) {
    if (recording) throw new Error('Disarm the mask trigger before recording an IQ take');
    args.push(...maskArguments(config, maskDirectory));
  }
  return args;
}
module.exports = { executable, sweepArguments, receiverArguments };
