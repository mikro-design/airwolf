// Replaying a selection of an IQ take: the receiver settings to decode it with,
// the native decode command line, and recorded context for decoded packets.
const gps = require('./gps-context.cjs');
const { loraArguments } = require('./lora-context.cjs');
const { esbReplayArguments } = require('./esb-context.cjs');
const { customReplayArguments } = require('./custom-context.cjs');
const { validatePacket } = require('./radio-packet.cjs');
const { observationDistance, formatArguments } = require('./iq-observations.cjs');
function replayConfig(item, settings, selectedPacket, first, end) {
  // Receiver settings choose the decoder; the hardware is the take's own.
  // Replaying a recording must not depend on the radio selected now (a
  // Pluto with no URI chosen yet, say).
  const config = settings
    ? {
        ...settings,
        backend: item.config?.backend,
        iio: item.config?.iio,
        fsw: item.config?.fsw,
        serial: item.config?.serial,
        amp: undefined,
        antennaPower: undefined,
      }
    : item.config
      ? { ...item.config }
      : undefined;
  // Older frame snapshots stored the advertising AA as connection settings.
  if (
    config?.decoder === 'ble' &&
    config.bleAccessAddress === 0x8e89bed6 &&
    config.bleCrcInit === 0x555555
  ) {
    delete config.bleAccessAddress;
    delete config.bleCrcInit;
    config.bleAdvertising = true;
  }
  if (!config || !config.decoder || config.decoder === 'none')
    throw new Error(
      'No decoder settings stored. Select a matching protocol in receiver settings and use those settings for this take.',
    );
  // Prefer the selected observation's measured physical setup. Overlapping
  // acquisition windows may carry different CFO estimates for the same cell.
  const selected = item.packets[selectedPacket];
  if (
    !settings &&
    config.decoder === 'gps' &&
    selected?.protocol === 'gps' &&
    selected.firstSample < end &&
    selected.endSample > first
  )
    config.gpsContext = { prn: selected.gpsPrn, dopplerHz: selected.gpsDopplerHz };
  // A promiscuous receiver reports an address only after a second frame
  // confirms it, so replaying one recorded frame would find nothing. The
  // selected frame's address was confirmed on receipt: replay for it.
  if (
    !settings &&
    config.decoder === 'esb' &&
    config.esb?.address === undefined &&
    selected?.protocol === 'esb' &&
    selected.firstSample < end &&
    selected.endSample > first
  )
    config.esb = {
      rate: selected.phy,
      address: Buffer.from(selected.bytes.slice(0, selected.esbAddressWidth)).toString('hex'),
      crc: selected.esbCrcBytes,
    };
  if (
    !settings &&
    config.decoder === 'lte' &&
    selected?.lteContext &&
    selected.firstSample < end &&
    selected.endSample > first
  )
    config.lteContext = { ...selected.lteContext };
  // A snapshot carries the verified receiver setup. For a longer take, use
  // recorded context only when the selection has one unambiguous cell setup.
  // These are synchronization hints; native still checks DCI and the TB CRC.
  if (!settings && config.decoder === 'lte' && !config.lteContext) {
    const contexts = item.packets
      .filter(
        (p) => p.lteContext && p.protocol === 'lte' && p.firstSample < end && p.endSample > first,
      )
      .sort(
        (a, b) =>
          Math.abs(a.firstSample - first) +
          Math.abs(a.endSample - end) -
          Math.abs(b.firstSample - first) -
          Math.abs(b.endSample - end),
      )
      .map((p) => p.lteContext);
    if (
      contexts.length &&
      contexts.every((c) =>
        ['pci', 'prb', 'ports', 'tdd', 'extendedCp', 'phichExtended', 'phichResources'].every(
          (k) => c[k] === contexts[0][k],
        ),
      )
    )
      config.lteContext = { ...contexts[0] };
  }
  // An NR cell is reported only once a second block confirms its frame
  // timing; a short selection may hold one block. Search it with the cell's
  // recorded context: the selected MIB's, else one unambiguous in range.
  if (!settings && config.decoder === 'nr' && !config.nrContext) {
    const contexts = [
      ...(selected?.protocol === 'nr' &&
      selected.nrContext &&
      selected.firstSample < end &&
      selected.endSample > first
        ? [selected]
        : item.packets.filter(
            (p) => p.protocol === 'nr' && p.nrContext && p.firstSample < end && p.endSample > first,
          )),
    ].map((p) => p.nrContext);
    if (
      contexts.length &&
      contexts.every((c) =>
        ['pci', 'scsKhz', 'ssbFrequencyHz'].every((k) => c[k] === contexts[0][k]),
      )
    )
      config.nrContext = { ...contexts[0] };
  }
  if (config.bleRole !== undefined) {
    if (config.decoder !== 'ble' || config.bleRole !== 'periodic-advertising')
      throw new Error('Invalid periodic IQ receiver role');
    // A role is recorded receive context, never inferred from an arbitrary AA
    // or user-entered settings. Require a validated observation in this take.
    const evidence = item.packets.filter(
      (p) =>
        p.bleRole === 'periodic-advertising' &&
        p.firstSample < end &&
        p.endSample > first &&
        p.frequencyHz === Math.round(config.frequency * 1e6) &&
        p.crcInit === config.bleCrcInit &&
        (p.bytes[0] | (p.bytes[1] << 8) | (p.bytes[2] << 16) | (p.bytes[3] << 24)) >>> 0 ===
          config.bleAccessAddress &&
        (p.phy?.startsWith('coded') ? 'coded' : p.phy) === (config.blePhy ?? '1m'),
    );
    if (!evidence.length || (settings && item.config?.bleRole !== 'periodic-advertising'))
      throw new Error('Periodic IQ decoding requires matching recorded receive context');
  } else if (
    config.decoder === 'ble' &&
    item.packets.some(
      (p) => p.bleRole === 'periodic-advertising' && p.firstSample < end && p.endSample > first,
    )
  ) {
    throw new Error('Use the stored periodic advertising settings for this IQ selection');
  }
  return config;
}
function replayArguments(item, first, end, config, frequency) {
  return [
    'decode',
    item.file,
    first,
    end - first,
    config.decoder,
    item.sampleRateHz,
    frequency,
    item.centerFrequencyHz,
    ...(config.decoder === 'esb'
      ? esbReplayArguments(config.esb)
      : config.decoder === 'custom'
        ? customReplayArguments(config.custom)
        : config.decoder === 'dsrc' || config.decoder === 'rfid'
          ? ['1m', 0, 0]
          : [
              config.blePhy ?? '1m',
              config.bleAccessAddress ?? 0x8e89bed6,
              config.bleCrcInit ?? 0x555555,
            ]),
    ...(config.bleRole === 'periodic-advertising' ? ['periodic-advertising'] : []),
    ...(config.decoder === 'lora' ? loraArguments(config.lora) : []),
    ...(config.gpsContext ? gps.acquisition(config.gpsContext) : []),
    ...(config.lteContext
      ? [
          config.lteContext.pci,
          config.lteContext.prb,
          config.lteContext.ports,
          Number(config.lteContext.tdd),
          Number(config.lteContext.extendedCp),
          Number(config.lteContext.phichExtended),
          config.lteContext.phichResources,
          config.lteContext.cfoHz,
        ]
      : []),
    ...(config.nrContext
      ? [
          config.nrContext.pci,
          config.nrContext.scsKhz,
          config.nrContext.ssbFrequencyHz,
          config.nrContext.cfoHz,
        ]
      : []),
    ...formatArguments(item),
  ];
}
// A replayed packet gets its time from the take and, when it matches one
// recorded observation, that observation's receive context.
function matchObservation(p, item) {
  p.time =
    (item.epochMs ?? 0) +
    ((item.firstSample + (p.gpsNavFirstSample ?? p.firstSample)) * 1000) / item.sampleRateHz;
  // Match both bytes and overlapping time. Repeated identical ACKs must not
  // be associated with an unrelated packet elsewhere in the take.
  let distance = Infinity,
    ambiguous = false;
  item.packets.forEach((reference, index) => {
    const candidate = observationDistance(p, reference);
    if (candidate < distance) {
      p.referenceIndex = index;
      distance = candidate;
      ambiguous = false;
    } else if (Number.isFinite(candidate) && candidate === distance) {
      ambiguous = true;
    }
  });
  if (ambiguous) delete p.referenceIndex;
  if (p.referenceIndex !== undefined) {
    const reference = item.packets[p.referenceIndex];
    const restored = { ...p };
    const keys = [
      'bleAuxType',
      ...(p.bleRole === 'periodic-advertising' ? ['periodicEvent'] : []),
      'captureEpoch',
      'timeUncertaintyUs',
      'connectionEvent',
      'bleDirection',
      'deviceSerial',
    ];
    for (const key of keys) if (reference[key] !== undefined) restored[key] = reference[key];
    try {
      // Imported annotations are untrusted. Validate only these contextual
      // additions against the freshly recovered bytes, channel and PHY.
      validatePacket(restored);
      if (keys.some((key) => reference[key] !== undefined)) {
        for (const key of keys) if (reference[key] !== undefined) p[key] = restored[key];
        p.captureContext = 'matched-observation';
      }
    } catch {
      /* Keep the independent replay result when context is invalid. */
    }
  }
}
module.exports = { replayConfig, replayArguments, matchObservation };
