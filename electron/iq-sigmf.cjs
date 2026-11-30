// SigMF metadata: bounded reading of a recording's metadata, and the metadata
// written beside an exported IQ selection.
const fs = require('node:fs/promises');
const { constants: fsConstants } = require('node:fs');
const { sampleFormat, shiftPacketRange } = require('./iq-observations.cjs');
// Check and read through one handle: a FIFO or device would block or never
// end, and a file that grows after a separate stat() would bypass the cap.
async function readMetadata(metaFile) {
  const limit = 8 * 1024 * 1024;
  // O_NONBLOCK keeps open() itself from waiting for a FIFO writer.
  const handle = await fs
    .open(metaFile, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0))
    .catch((error) => {
      // Some platforms refuse to open a directory at all.
      if (error.code === 'EISDIR') throw new Error('SigMF metadata must be a regular file');
      throw error;
    });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('SigMF metadata must be a regular file');
    if (info.size > limit) throw new Error('SigMF metadata exceeds 8 MiB');
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
      if (length > limit) throw new Error('SigMF metadata exceeds 8 MiB');
    }
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}
// decoded: the last selection decode of this take when it covered exactly
// this range, else undefined.
function exportMetadata(item, first, end, description, sha512, decoded) {
  const observed = item.packets
    .filter((p) => p.firstSample >= first && p.endSample <= end)
    .map((p) => shiftPacketRange(p, first, end));
  const source = {
    captureId: item.id,
    epochMs: item.epochMs,
    firstSample: item.firstSample + first,
    endSample: item.firstSample + end,
    config: decoded ? decoded.config : item.config,
    reason: item.reason,
    synthetic: item.synthetic,
    queueDroppedSamples: item.queueDroppedSamples,
    ...(item.deviceShortfalls ? { deviceShortfalls: item.deviceShortfalls } : {}),
    packetOverflow: item.packetOverflow,
  };
  const metadata = {
    global: {
      'core:datatype': sampleFormat(item).datatype,
      'airwolf:adc_bits': sampleFormat(item).bits,
      'airwolf:full_scale': 2 ** (sampleFormat(item).bits - 1),
      'core:sample_rate': item.sampleRateHz,
      'core:version': '1.2.6',
      'core:sha512': sha512,
      'core:hw': item.imported
        ? 'Imported IQ'
        : item.config?.backend === 'pluto'
          ? 'Pluto/AD936x'
          : item.config?.backend === 'fsw'
            ? 'R&S FSW'
            : 'HackRF One',
      'core:recorder': 'Airwolf',
      'core:description': description,
      'core:extensions': [{ name: 'airwolf', version: '1.0.0', optional: true }],
      'airwolf:source': source,
      ...(decoded
        ? {
            'airwolf:selection_decode': {
              ...decoded,
              independentOracle: false,
              packets: decoded.packets.map(({ referenceIndex, ...p }) => ({
                // References are local to the original take. Reopening
                // recomputes matches against the exported annotations.
                ...shiftPacketRange(p, first, end),
              })),
              firstSample: 0,
              endSample: end - first,
            },
          }
        : {}),
    },
    captures: [
      {
        'core:sample_start': 0,
        'core:frequency': item.centerFrequencyHz,
        ...(item.epochMs === undefined
          ? {}
          : {
              'core:datetime': new Date(
                item.epochMs + ((item.firstSample + first) * 1000) / item.sampleRateHz,
              ).toISOString(),
            }),
        'core:global_index': item.firstSample + first,
      },
    ],
    annotations: observed.map((p) => ({
      'core:sample_start': p.firstSample,
      'core:sample_count': p.endSample - p.firstSample,
      'core:label': `${p.protocol.toUpperCase()} · ${p.bytes.length} bytes`,
      'airwolf:observed_packet': p,
    })),
  };
  return metadata;
}
module.exports = { readMetadata, exportMetadata };
