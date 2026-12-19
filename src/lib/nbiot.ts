// NB-IoT downlink broadcast: MIB-NB (TS 36.331 BCCH-BCH-Message-NB) and
// SIB1-NB (BCCH-DL-SCH-Message-NB), both CRC-verified by the native receiver.
import type { Frame, NbiotChannel, NbiotFields, NbiotMode } from './types';

const DISSECTORS: Record<NbiotChannel, string> = {
  'bcch-bch': 'lte-rrc.bcch.bch.nb',
  'bcch-dl-sch': 'lte-rrc.bcch.dl.sch.nb',
};
export const NBIOT_CHANNELS = Object.keys(DISSECTORS) as NbiotChannel[];
/** Wireshark exported-PDU prefix naming the NB-IoT RRC dissector. */
export function nbiotPduPrefix(channel: NbiotChannel): number[] {
  const name = [...new TextEncoder().encode(DISSECTORS[channel])];
  const padded = Math.ceil(name.length / 4) * 4;
  return [0, 12, 0, padded, ...name, ...Array(padded - name.length).fill(0), 0, 0, 0, 0];
}
/** SIB1-NB transport block sizes in bytes (TS 36.213 Table 16.4.1.5.2-1). */
export const NBIOT_SIB1_BYTES = [26, 41, 55, 85];
export const NBIOT_MODES: NbiotMode[] = [
  'inband-same-pci',
  'inband-different-pci',
  'guardband',
  'standalone',
];
const MODE_NAMES: Record<NbiotMode, string> = {
  'inband-same-pci': 'in-band, same PCI',
  'inband-different-pci': 'in-band, different PCI',
  guardband: 'guard band',
  standalone: 'standalone',
};
export const nbiotModeName = (mode: NbiotMode) => MODE_NAMES[mode];

export interface NbiotMib {
  /** The four SFN bits the MIB carries; the NPBCH timing gives the six LSBs. */
  sfnHigh: number;
  hyperSfnLow: number;
  /** schedulingInfoSIB1-r13: SIB1-NB repetitions and transport block size. */
  schedulingInfoSib1: number;
  sib1Repetitions?: 4 | 8 | 16;
  sib1Bits?: number;
  valueTag: number;
  accessBarring: boolean;
  mode: NbiotMode;
}
/** The MIB-NB from its 34 bits (5 bytes, padded). */
export function nbiotMib(bytes: ArrayLike<number>): NbiotMib | undefined {
  if (bytes.length !== 5) return undefined;
  let at = 0;
  const bits = (n: number) => {
    let v = 0;
    for (let k = 0; k < n; k++, at++) v = (v << 1) | ((bytes[at >> 3] >> (7 - (at & 7))) & 1);
    return v;
  };
  const sfnHigh = bits(4),
    hyperSfnLow = bits(2),
    schedulingInfoSib1 = bits(4),
    valueTag = bits(5),
    accessBarring = bits(1) === 1,
    mode = NBIOT_MODES[bits(2)];
  const reserved = schedulingInfoSib1 > 11;
  return {
    sfnHigh,
    hyperSfnLow,
    schedulingInfoSib1,
    sib1Repetitions: reserved ? undefined : ([4, 8, 16] as const)[schedulingInfoSib1 % 3],
    sib1Bits: reserved ? undefined : [208, 328, 440, 680][Math.floor(schedulingInfoSib1 / 3)],
    valueTag,
    accessBarring,
    mode,
  };
}

export function nbiotSummary(frame: Frame): Frame {
  frame.hasFcs = false;
  frame.channel = null;
  frame.source = 'Cell';
  frame.destination = 'Broadcast';
  if ((frame.nbiotChannel ?? 'bcch-bch') === 'bcch-bch') {
    frame.type = 'BCCH-BCH · MIB-NB';
    const mib = nbiotMib(frame.bytes);
    if (!mib) {
      frame.type = 'Malformed MIB-NB';
      frame.warnings.push('An NB-IoT MIB is 34 bits, sent as 5 bytes.');
      frame.summary = frame.type;
      return frame;
    }
    frame.summary = `MIB-NB · ${nbiotModeName(mib.mode)} · ${
      mib.sib1Repetitions
        ? `SIB1-NB ×${mib.sib1Repetitions}, ${mib.sib1Bits} bits`
        : 'SIB1-NB schedule reserved'
    }${mib.accessBarring ? ' · access barring' : ''}`;
  } else {
    frame.type = 'BCCH-DL-SCH · SIB1-NB';
    if (!NBIOT_SIB1_BYTES.includes(frame.bytes.length))
      frame.warnings.push('SIB1-NB carries 208, 328, 440 or 680 bits (TS 36.213 16.4.1.5.2).');
    frame.summary = 'SIB1-NB';
  }
  return frame;
}

/** A received NB-IoT packet's frame fields: cell, timing and CRC-verified integrity. */
export function nbiotPacketMetadata(
  packet: NbiotFields & { protocol: string; integrity?: Frame['integrity'] },
): Partial<Frame> {
  if (packet.protocol !== 'nbiot') return {};
  return {
    integrity: packet.integrity ?? 'unchecked',
    source: `NCellID ${packet.nbiotCell}`,
    nbiotChannel: packet.nbiotChannel,
    nbiotCell: packet.nbiotCell,
    nbiotSfn: packet.nbiotSfn,
    nbiotSubframe: packet.nbiotSubframe,
    nbiotPorts: packet.nbiotPorts,
    nbiotMode: packet.nbiotMode,
    nbiotCombinedSubframes: packet.nbiotCombinedSubframes,
    nbiotCfoHz: packet.nbiotCfoHz,
    nbiotSnrDb: packet.nbiotSnrDb,
    nbiotRsrpDb: packet.nbiotRsrpDb,
    nbiotRsrqDb: packet.nbiotRsrqDb,
    ...(packet.nbiotCarrierOffsetHz !== undefined
      ? { nbiotCarrierOffsetHz: packet.nbiotCarrierOffsetHz }
      : {}),
  };
}
