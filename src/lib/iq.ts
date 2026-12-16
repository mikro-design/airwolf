import { gpsMetadata } from './gps';
import { nrPacketMetadata } from './nr';
import { nbiotPacketMetadata } from './nbiot';
import type { Frame, NativePacket } from './types';
import { decode } from './decoder';
import { esbPacketMetadata, packetBlePhy } from './esb';
import { dsrcPacketMetadata } from './dsrc';
import { rfidPacketMetadata } from './rfid';
import { EnOceanProfileContext } from './enocean-profile';
import { ZigbeeCounterContext } from './zigbee-counters';
import type { CustomSettings } from './custom-format';
// customFormat: the format custom-protocol packets were received with (their
// fields and CRC follow it).
export function iqFrames(packets: readonly NativePacket[], customFormat?: CustomSettings): Frame[] {
  const profiles = new EnOceanProfileContext(),
    counters = new ZigbeeCounterContext();
  return packets.map((packet, i) =>
    counters.apply(profiles.apply(iqFrame(packet, i + 1, customFormat))),
  );
}
export function iqFrame(packet: NativePacket, id: number, customFormat?: CustomSettings): Frame {
  const frame = decode(packet.bytes, packet.protocol, {
    id,
    time: packet.time / 1000,
    channel: packet.protocol === 'rfid' ? null : packet.channel,
    origin: 'live',
    crcInit: packet.crcInit,
    bleRole: packet.bleRole,
    periodicEvent: packet.periodicEvent,
    bleAuxType: packet.bleAuxType,
    lteChannel: packet.lteChannel,
    nbiotChannel: packet.nbiotChannel,
    lora: packet.lora,
    uwb: packet.uwb,
    ...esbPacketMetadata(packet),
    ...dsrcPacketMetadata(packet),
    ...rfidPacketMetadata(packet),
    ...(packet.protocol === 'custom'
      ? { customFormat, customSyncErrors: packet.customSyncErrors }
      : {}),
    fecErrors: packet.fecErrors,
  });
  return {
    ...frame,
    captureContext: packet.captureContext,
    warnings:
      packet.captureContext === 'matched-observation'
        ? [
            ...frame.warnings,
            'Capture receive context restored from matching metadata; PHY and CRC were decoded from this IQ selection.',
          ]
        : frame.warnings,
    iqRef: packet.iqRef,
    ...gpsMetadata(packet),
    firstSample: packet.firstSample,
    endSample: packet.endSample,
    phy: packetBlePhy(packet),
    bleDirection: packet.bleDirection,
    bleCteUs: packet.bleCteUs,
    bleCteComplete: packet.bleCteComplete,
    bleAuxType: packet.bleAuxType,
    lora: packet.lora,
    loraReplayEndSample: packet.loraReplayEndSample,
    wifiRateMbps: packet.wifiRateMbps,
    wifiPhy: packet.wifiPhy,
    wifiPreamble: packet.wifiPreamble,
    wifiHt: packet.wifiHt,
    ltePci: packet.ltePci,
    ltePrb: packet.ltePrb,
    lteSfn: packet.lteSfn,
    ltePorts: packet.ltePorts,
    lteTdd: packet.lteTdd,
    lteChannel: packet.lteChannel,
    lteRnti: packet.lteRnti,
    lteSubframe: packet.lteSubframe,
    lteMcs: packet.lteMcs,
    lteRv: packet.lteRv,
    lteSnrDb: packet.lteSnrDb,
    lteRsrpDb: packet.lteRsrpDb,
    lteRsrqDb: packet.lteRsrqDb,
    lteContext: packet.lteContext,
    lteTransportFirstSample: packet.lteTransportFirstSample,
    lteTransportEndSample: packet.lteTransportEndSample,
    ...nrPacketMetadata(packet),
    ...nbiotPacketMetadata(packet),
    timeUncertaintyUs: packet.timeUncertaintyUs,
    fecErrors: packet.fecErrors,
    deviceSerial: packet.deviceSerial,
    captureEpoch: packet.captureEpoch,
    connectionEvent: packet.connectionEvent,
    id,
    time: packet.time / 1000,
    frequency: packet.frequencyHz / 1e6,
    // LTE transport CRC bits are removed by the PHY worker. Other protocols
    // retain enough bytes/metadata to calculate integrity independently here.
    integrity: ['lte', 'nr', 'nbiot', 'gps'].includes(packet.protocol)
      ? (packet.integrity ?? frame.integrity)
      : frame.integrity,
    ...(packet.protocol === 'lte'
      ? {
          source: `PCI ${packet.ltePci}`,
          summary: `${frame.type} · PCI ${packet.ltePci} · ${packet.ltePrb} PRB · SFN ${packet.lteSfn}`,
        }
      : packet.protocol === 'nr'
        ? { summary: `${frame.type} · PCI ${packet.nrPci} · SFN ${packet.nrSfn}` }
        : packet.protocol === 'nbiot'
          ? { summary: `${frame.summary} · NCellID ${packet.nbiotCell} · SFN ${packet.nbiotSfn}` }
          : {}),
  };
}
export function iqLane(frame: Frame): string {
  if (frame.integrity === 'invalid') return 'Failed candidates';
  if (!frame.source || ['—', 'Unknown', 'unknown', 'N/A'].includes(frame.source))
    return 'Unattributed frames';
  return frame.source;
}

// PHY timing comes from receiver observations. Coded/interleaved bytes do not
// have a simple byte-to-IQ map. LTE retains acquisition context for replay.
export function iqPhySections(frame: Frame, rate: number) {
  if (
    frame.protocol === 'gps' &&
    frame.firstSample !== undefined &&
    frame.endSample !== undefined &&
    frame.gpsNavFirstSample !== undefined &&
    frame.gpsNavEndSample !== undefined
  )
    return [
      {
        label: 'Acquisition / bit synchronization',
        first: frame.firstSample,
        end: frame.gpsNavFirstSample,
      },
      {
        label: `LNAV subframe ${frame.gpsSubframe} · 10 words`,
        first: frame.gpsNavFirstSample,
        end: frame.gpsNavEndSample,
      },
      { label: 'Following preamble', first: frame.gpsNavEndSample, end: frame.endSample },
    ].filter((section) => section.end > section.first);
  if (
    frame.protocol === 'lora' &&
    frame.firstSample !== undefined &&
    frame.endSample !== undefined &&
    frame.loraReplayEndSample !== undefined
  )
    return [
      { label: 'LoRa packet interval', first: frame.firstSample, end: frame.endSample },
      { label: 'Replay context', first: frame.endSample, end: frame.loraReplayEndSample },
    ].filter((section) => section.end > section.first);
  if (
    frame.protocol === 'lte' &&
    frame.firstSample !== undefined &&
    frame.endSample !== undefined &&
    frame.lteTransportFirstSample !== undefined &&
    frame.lteTransportEndSample !== undefined
  ) {
    return [
      {
        label: 'Acquisition context',
        first: frame.firstSample,
        end: frame.lteTransportFirstSample,
      },
      {
        label: frame.lteChannel === 'pcch' ? 'Paging transport span' : 'SI transport span',
        first: frame.lteTransportFirstSample,
        end: frame.lteTransportEndSample,
      },
      { label: 'Trailing context', first: frame.lteTransportEndSample, end: frame.endSample },
    ].filter((section) => section.end > section.first);
  }
  if (
    frame.protocol !== 'wifi' ||
    !frame.wifiRateMbps ||
    frame.firstSample === undefined ||
    frame.endSample === undefined
  )
    return [];
  const first = frame.firstSample;
  if (frame.wifiPhy === 'dsss' || frame.wifiPhy === 'cck') {
    if (!frame.wifiPreamble) return [];
    const short = frame.wifiPreamble === 'short';
    const preamble = first + Math.round(rate * (short ? 72 : 144) * 1e-6);
    const header = first + Math.round(rate * (short ? 96 : 192) * 1e-6);
    return [
      { label: `${short ? 'Short' : 'Long'} preamble`, first, end: preamble },
      { label: 'PLCP header', first: preamble, end: header },
      {
        label: `DATA · ${frame.wifiPhy.toUpperCase()} ${frame.wifiRateMbps} Mb/s`,
        first: header,
        end: frame.endSample,
      },
    ]
      .map((section) => ({ ...section, end: Math.min(section.end, frame.endSample!) }))
      .filter((section) => section.end > section.first);
  }
  if (frame.wifiPhy === 'ht' && frame.wifiHt) {
    const h = frame.wifiHt;
    const samples = (microseconds: number) => Math.round(rate * microseconds * 1e-6);
    const sig = first + samples(h.format === 'greenfield' ? 16 : 20);
    const header = sig + samples(8);
    const data =
      first +
      samples(
        (h.format === 'greenfield' ? 24 : 36) +
          4 * (h.stbc + (h.extensionStreams === 3 ? 4 : h.extensionStreams)),
      );
    return [
      {
        label: h.format === 'greenfield' ? 'HT training' : 'Legacy preamble / L-SIG',
        first,
        end: sig,
      },
      { label: 'HT-SIG', first: sig, end: header },
      { label: 'HT training', first: header, end: data },
      {
        label: `${h.aggregateOffset === undefined ? 'DATA' : 'A-MPDU · shared IQ'}${h.symbols === undefined ? '' : ` · ${h.symbols} symbols`} · MCS ${h.mcs} · ${h.coding.toUpperCase()}`,
        first: data,
        end: frame.endSample,
      },
    ].filter((section) => section.end > section.first);
  }
  const symbols = Math.ceil((16 + frame.bytes.length * 8 + 6) / (frame.wifiRateMbps * 4));
  return [
    { label: 'Preamble', first, end: first + Math.round(rate * 16e-6) },
    {
      label: 'L-SIG',
      first: first + Math.round(rate * 16e-6),
      end: first + Math.round(rate * 20e-6),
    },
    {
      label: `DATA · ${symbols} symbols`,
      first: first + Math.round(rate * 20e-6),
      end: Math.min(frame.endSample, first + Math.round(rate * (20 + symbols * 4) * 1e-6)),
    },
  ];
}
