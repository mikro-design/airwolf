// R&S FSW signal analyzer over LAN (SCPI raw socket). The native worker
// captures to the analyzer's memory in bursts and fetches each one; the
// decoders are the Pluto worker's, so settings mirror its checks.
const path = require('node:path');
const { existsSync } = require('node:fs');
const uwb = require('./uwb.cjs');
function executable() {
  if (process.env.AIRWOLF_FSW_PATH) return process.env.AIRWOLF_FSW_PATH;
  const binary = process.platform === 'win32' ? 'airwolf-fsw.exe' : 'airwolf-fsw';
  const paths = [
    process.resourcesPath && path.join(process.resourcesPath, 'native', binary),
    path.join(__dirname, '..', 'native', 'build', 'bin', binary),
  ].filter(Boolean);
  return paths.find(existsSync) || paths.at(-1);
}
// A host name, IPv4 address or bracketed IPv6 address, with an optional port.
function host(value) {
  if (
    typeof value !== 'string' ||
    value.length > 255 ||
    !/^(?:[a-zA-Z0-9][a-zA-Z0-9.-]*|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?$/.test(value)
  )
    throw new Error('Enter the FSW host name or IP address');
  const port = value.match(/:([0-9]{1,5})$/);
  if (port && (Number(port[1]) < 1 || Number(port[1]) > 65535))
    throw new Error('FSW port must be 1–65535');
  return value;
}
// Capture lengths offered: each capture is continuous; the time spent
// fetching it over the network is not received.
const captureMs = [20, 50, 200, 1000];
function validate(config) {
  if (config.backend !== 'fsw') {
    if (config.fsw !== undefined) throw new Error('FSW settings require the FSW backend');
    return;
  }
  const s = config.fsw;
  if (!s || typeof s !== 'object') throw new Error('Enter the FSW host name or IP address');
  host(s.host);
  if (!Number.isFinite(s.referenceLevel) || s.referenceLevel < -130 || s.referenceLevel > 30)
    throw new Error('FSW reference level must be −130 to +30 dBm');
  if (!(config.decoder === 'uwb' ? uwb.CAPTURE_MS : captureMs).includes(s.captureMs))
    throw new Error(
      config.decoder === 'uwb'
        ? 'UWB captures are 0.25, 1 or 5 ms'
        : 'FSW captures are 20, 50, 200 or 1000 ms',
    );
  // UWB frames are rare and short: captures start on the FSW's IF power
  // trigger, with a little signal before it kept. Other decoders capture
  // continuously.
  if (config.decoder === 'uwb') {
    if (!Number.isFinite(s.triggerLevel) || s.triggerLevel < -55 || s.triggerLevel > 30)
      throw new Error('FSW trigger level must be −55 to +30 dBm');
  } else if (s.triggerLevel !== undefined)
    throw new Error('The FSW trigger level applies to UWB captures');
  if (config.iio !== undefined || config.serial !== undefined)
    throw new Error('Select the FSW by its host, not a Pluto URI or HackRF serial');
  if (config.decoder === 'gps')
    throw new Error('GPS needs continuous reception; the FSW receives in bursts');
  if (config.bleFollow || config.bleAuxFollow || config.blePeriodicFollow || config.bleDiscover)
    throw new Error(
      'The FSW supports fixed-channel BLE capture; channel following needs continuous reception',
    );
}
function arguments_(config) {
  return [
    '--live',
    '--uri',
    config.fsw.host,
    '--reference-level',
    String(config.fsw.referenceLevel),
    '--capture-samples',
    String(Math.round((config.fsw.captureMs / 1000) * config.sampleRate * 1e6)),
    ...(config.fsw.triggerLevel !== undefined
      ? ['--trigger-level', String(config.fsw.triggerLevel)]
      : []),
  ];
}
// Explore sweeps: the FSW sweeps each range itself (Spectrum mode, 10 kHz
// RBW), with 0 dBFS at the reference level.
function sweepArguments(config) {
  return [
    '--uri',
    config.fsw.host,
    '--reference-level',
    String(config.fsw.referenceLevel),
    '--sweep',
    config.sweep.map(([low, high]) => `${low}:${high}`).join(','),
    '--stop-on-stdin-eof',
  ];
}
function info(execFile, request) {
  if (!request || request.backend !== 'fsw' || request.uri === undefined)
    throw new Error('Invalid receiver query');
  const address = host(request.uri);
  return new Promise((resolve) =>
    execFile(
      executable(),
      ['--uri', address, '--probe'],
      { timeout: 10000, maxBuffer: 65536, windowsHide: true },
      (error, stdout, stderr) => {
        if (error)
          return resolve({
            available: false,
            details:
              error.code === 'ENOENT'
                ? 'FSW support is not included in this build.'
                : error.killed
                  ? `No answer from ${address} on port 5025 (SCPI). Check the address and that the FSW is on this network.`
                  : stderr.trim().replace(/^FSW receiver: /, '') || error.message,
          });
        try {
          const value = JSON.parse(stdout);
          if (
            value.version !== 1 ||
            value.type !== 'device' ||
            value.uri !== address ||
            value.validBits !== 16
          )
            throw new Error('Invalid FSW response');
          resolve({
            available: true,
            details: String(value.description).slice(0, 1024),
            fsw: {
              host: address,
              serial: String(value.serial).slice(0, 64),
              frequencyRange: String(value.frequencyRange).slice(0, 128),
            },
          });
        } catch (e) {
          resolve({ available: false, details: e.message });
        }
      },
    ),
  );
}
module.exports = {
  executable,
  validate,
  info,
  host,
  arguments: arguments_,
  sweepArguments,
  captureMs,
};
