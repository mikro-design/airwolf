import { pcapLinkFor, pcapRecord, pcapUnsupported } from './capture';
import type { Frame, LivePcapBatch } from './types';

// Turn new live frames into PCAP records, as consecutive runs of one link
// type so that a single PCAPNG file keeps arrival order. Frames with no PCAP
// representation (GPS, DSRC, ESB, RFID) or that a link type cannot hold are
// counted, never written partially.
// `skipped` counts both; `noLinkType` only those with no PCAP representation.
export function livePcapBatches(frames: Frame[]): {
  batches: LivePcapBatch[];
  skipped: number;
  noLinkType: number;
} {
  const runs: { linkType: number; snaplen: number; records: Uint8Array[]; size: number }[] = [];
  let skipped = 0,
    noLinkType = 0;
  for (const frame of frames) {
    if (pcapUnsupported(frame)) {
      skipped++;
      noLinkType++;
      continue;
    }
    const link = pcapLinkFor(frame);
    let record: Uint8Array;
    try {
      record = pcapRecord(frame, link.linkType);
    } catch {
      skipped++;
      continue;
    }
    let run = runs.at(-1);
    if (run?.linkType !== link.linkType)
      runs.push((run = { linkType: link.linkType, snaplen: link.snaplen, records: [], size: 0 }));
    run.records.push(record);
    run.size += record.length;
  }
  const batches: LivePcapBatch[] = runs.map((run) => {
    const records = new Uint8Array(run.size);
    let offset = 0;
    for (const record of run.records) {
      records.set(record, offset);
      offset += record.length;
    }
    return { linkType: run.linkType, snaplen: run.snaplen, records };
  });
  return { batches, skipped, noLinkType };
}

/** The notice shown when a live capture to file stops. */
export function livePcapStopNotice(
  state: { frames: number; files: { path: string }[] },
  { skipped, noLinkType, dropped }: { skipped: number; noLinkType: number; dropped: number },
) {
  const where = !state.files.length
    ? 'No frames were written; no file was created.'
    : `Saved ${state.frames.toLocaleString()} frame${state.frames === 1 ? '' : 's'} to ${new Set(state.files.map((f) => f.path)).size === 1 ? state.files[0].path : `${state.files.length} files (one per link type)`}.`;
  const reasons = [
    noLinkType &&
      `${noLinkType.toLocaleString()} had no PCAP link type (GPS, DSRC, ESB, RFID: use IQ capture)`,
    skipped - noLinkType &&
      `${(skipped - noLinkType).toLocaleString()} could not be represented in their link type`,
    dropped &&
      `${dropped.toLocaleString()} were dropped before display under overload (in no file)`,
  ].filter(Boolean);
  return `${where}${reasons.length ? ` Not written: ${reasons.join('; ')}.` : ''}`;
}
