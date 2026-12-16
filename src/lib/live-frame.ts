// One native receiver packet as a displayed frame, before the EnOcean
// equipment profile and Zigbee counters (which keep state across frames).
import type { CustomSettings } from './custom-format';
import { decode, markMalformed } from './decoder';
import { dsrcPacketMetadata } from './dsrc';
import { rfidPacketMetadata } from './rfid';
import { esbPacketMetadata, packetBlePhy } from './esb';
import { gpsMetadata } from './gps';
import { nrPacketMetadata } from './nr';
import { nbiotPacketMetadata } from './nbiot';
import type { Frame, NativePacket } from './types';

export function liveFrame(
  packet: NativePacket,
  id: number,
  customFormat: CustomSettings | undefined,
): Frame {
  return {
    ...markMalformed(
      decode(packet.bytes, packet.protocol, {
        id,
        time: packet.time / 1000,
        channel:
          packet.protocol.startsWith('enocean') || packet.protocol === 'rfid'
            ? null
            : packet.channel,
        origin: 'live',
        crcInit: packet.crcInit,
        bleDiscovered: packet.bleDiscovered,
        bleRole: packet.bleRole,
        periodicEvent: packet.periodicEvent,
        bleAuxType: packet.bleAuxType,
        lteChannel: packet.lteChannel,
        nbiotChannel: packet.nbiotChannel,
        lteRnti: packet.lteRnti,
        lora: packet.lora,
        uwb: packet.uwb,
        ...esbPacketMetadata(packet),
        ...dsrcPacketMetadata(packet),
        ...rfidPacketMetadata(packet),
        ...(packet.protocol === 'custom'
          ? {
              customFormat,
              customSyncErrors: packet.customSyncErrors,
            }
          : {}),
        fecErrors: packet.fecErrors,
      }),
      packet.malformed,
    ),
    frequency: packet.frequencyHz / 1e6,
    iqRef: packet.iqRef,
    ...gpsMetadata(packet),
    firstSample: packet.firstSample,
    endSample: packet.endSample,
    phy: packetBlePhy(packet),
    bleDirection: packet.bleDirection,
    ...(packet.bleDiscovered ? { bleDiscovered: true } : {}),
    bleCteUs: packet.bleCteUs,
    bleCteComplete: packet.bleCteComplete,
    bleAuxType: packet.bleAuxType,
    lora: packet.lora,
    loraReplayEndSample: packet.loraReplayEndSample,
    ...(packet.protocol === 'lora'
      ? { integrity: packet.integrity ?? ('unchecked' as const) }
      : {}),
    wifiRateMbps: packet.wifiRateMbps,
    wifiPhy: packet.wifiPhy,
    wifiPreamble: packet.wifiPreamble,
    wifiHt: packet.wifiHt,
    ...(packet.protocol === 'lte'
      ? {
          integrity: packet.integrity ?? ('unchecked' as const),
          source: `PCI ${packet.ltePci}`,
          ltePci: packet.ltePci,
          ltePrb: packet.ltePrb,
          ltePorts: packet.ltePorts,
          lteSfn: packet.lteSfn,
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
        }
      : {}),
    ...nrPacketMetadata(packet),
    ...nbiotPacketMetadata(packet),
    fecErrors: packet.fecErrors,
    deviceSerial: packet.deviceSerial,
    captureEpoch: packet.captureEpoch,
    timeUncertaintyUs: packet.timeUncertaintyUs,
    connectionEvent: packet.connectionEvent,
  };
}
