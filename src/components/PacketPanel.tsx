import { useMemo, useRef, type RefObject } from 'react';
import {
  ArrowDownToLine,
  CircleDot,
  FileCode2,
  ListEnd,
  ListFilter,
  Radio,
  Search,
  Trash2,
} from 'lucide-react';
import GpsStatus from './GpsStatus';
import PacketTable from './PacketTable';
import type { PacketFilters } from '../hooks/usePacketFilters';
import type { ReceiverSettings } from '../hooks/useReceiverSettings';
import { customFormatLabel, customProblem } from '../lib/custom-format';
import { esbRateLabel } from '../lib/esb';
import { FRAME_HISTORY_OPTIONS } from '../lib/frame-history';
import { blePhyLabel } from '../lib/receiver';
import type { SourceMode } from '../lib/receiver-config';
import type { Frame, LivePcapState } from '../lib/types';
import { useSpectrum, type SpectrumStore } from '../lib/spectrum-store';

/** The captured packets: filters, list actions, the table and its footer. */
export default function PacketPanel({
  rx,
  mode,
  frames,
  filters,
  filterRef,
  selectedFrame,
  timeOrigin,
  onSelect,
  active,
  liveActive,
  spectrum,
  displayFrequency,
  packetDrops,
  frameHistory,
  onFrameHistory,
  livePcap,
  onToggleLivePcap,
  onHex,
  onClear,
  onExport,
  onDemo,
}: {
  rx: ReceiverSettings;
  mode: SourceMode;
  frames: Frame[];
  filters: PacketFilters;
  filterRef: RefObject<HTMLInputElement | null>;
  selectedFrame: Frame | undefined;
  timeOrigin: number;
  onSelect(id: number): void;
  /** The demo or live receiver is running. */
  active: boolean;
  liveActive: boolean;
  spectrum: SpectrumStore;
  displayFrequency: number;
  packetDrops: number;
  frameHistory: number;
  onFrameHistory(limit: number): void;
  livePcap: LivePcapState | null;
  onToggleLivePcap(): void;
  onHex(): void;
  onClear(): void;
  onExport(): void;
  /** Switches to the synthetic demo; offered when no receiver is connected. */
  onDemo(): void;
}) {
  const gpsSatellites = useSpectrum(spectrum, (d) =>
    d?.decoder === 'gps' ? d.gpsSatellites : undefined,
  );
  const queueDrops = useSpectrum(spectrum, (d) => d?.packetQueueDrops ?? 0);
  const packetScroll = useRef<HTMLDivElement>(null);
  const { filtered, followLatest, changePacketFollow, view, setView } = filters;
  const errors = useMemo(() => frames.filter((f) => f.integrity === 'invalid').length, [frames]);
  const devices = useMemo(
    () => new Set(frames.map((f) => f.source).filter((s) => s !== '—')).size,
    [frames],
  );
  return (
    <section id="packet-list-pane" className="panel packet-panel" aria-label="Captured packets">
      <div className="panel-heading">
        <div className="panel-title">
          <ListFilter size={15} /> Packets{' '}
          <span className="tag">{frames.length.toLocaleString()}</span>
          {mode === 'demo' && <span className="tag">Synthetic</span>}
        </div>
        <div className="filter-bar">
          <label className="search">
            <Search size={14} />
            <input
              ref={filterRef}
              aria-label="Filter packets"
              placeholder="Filter by text, address, protocol…"
              value={filters.query}
              onChange={(e) => filters.setQuery(e.target.value)}
            />
            <kbd>⌘ / Ctrl K</kbd>
          </label>
          <select
            aria-label="Integrity filter"
            value={filters.integrity}
            onChange={(e) => filters.setIntegrity(e.target.value)}
          >
            <option value="all">All integrity states</option>
            <option value="valid">CRC / FCS correct</option>
            <option value="invalid">CRC / FCS incorrect</option>
            <option value="unchecked">Not checked</option>
          </select>
          <button
            className="icon-button"
            aria-label="Decode raw hex frame"
            title="Decode raw hex frame"
            onClick={onHex}
          >
            <FileCode2 size={16} />
          </button>
        </div>
        <div className="panel-actions">
          {mode !== 'import' && (
            <button
              className={`text-button follow-latest ${followLatest ? 'selected' : ''}`}
              aria-pressed={followLatest}
              aria-label="Follow latest"
              onClick={() => changePacketFollow(!followLatest)}
              title="Scroll to new packets without changing the inspector. Scroll up to pause; return to the bottom to resume."
            >
              <ListEnd size={14} /> Follow
            </button>
          )}
          <div className="segmented">
            <button
              aria-pressed={view === 'table'}
              className={view === 'table' ? 'selected' : ''}
              onClick={() => setView('table')}
            >
              Table
            </button>
            <button
              aria-pressed={view === 'frames'}
              className={view === 'frames' ? 'selected' : ''}
              onClick={() => setView('frames')}
            >
              Frames
            </button>
          </div>
          <button
            className="text-button"
            onClick={onClear}
            disabled={!frames.length}
            aria-label="Clear packets"
            title="Clear all packets from this list. Reception continues."
          >
            <Trash2 size={14} /> Clear
          </button>
          <button
            className="text-button"
            aria-label="Export PCAP"
            onClick={onExport}
            disabled={!filtered.length}
          >
            <ArrowDownToLine size={14} /> Export
          </button>
          {window.livePcap && (mode === 'live' || livePcap?.active) && (
            <button
              className={`text-button${livePcap?.active ? ' recording' : ''}`}
              aria-pressed={!!livePcap?.active}
              aria-label={livePcap?.active ? 'Stop capture to file' : 'Capture to file'}
              onClick={onToggleLivePcap}
              title={
                livePcap?.active
                  ? `Writing every decoded live frame the display receives to ${livePcap.path} (frames dropped under overload are counted, not written). Click to stop.`
                  : 'Write every decoded live frame to a PCAP file as it arrives, independent of the list limit and filters.'
              }
            >
              <CircleDot size={14} />{' '}
              {livePcap?.active
                ? `Recording · ${livePcap.frames.toLocaleString()}`
                : 'Capture to file'}
            </button>
          )}
        </div>
      </div>
      {rx.profile.id === 'gps' && (
        <GpsStatus
          satellites={gpsSatellites}
          running={liveActive}
          antennaPower={rx.backend === 'hackrf' && rx.antennaPower}
        />
      )}
      <div className="packet-scroll" ref={packetScroll}>
        <PacketTable
          frames={filtered}
          selectedId={selectedFrame?.id}
          timeOrigin={timeOrigin}
          view={view}
          onSelect={onSelect}
          scrollRef={packetScroll}
          followLatest={mode !== 'import' && followLatest}
          followEnabled={mode !== 'import'}
          onFollowChange={changePacketFollow}
        />
        {!filtered.length && (
          <div className="empty">
            <Radio size={22} />
            <strong>
              {mode === 'live'
                ? frames.length
                  ? 'No matching packets'
                  : active
                    ? 'Waiting for packets'
                    : 'Receiver stopped'
                : frames.length
                  ? 'No matching packets'
                  : 'No packets in this session'}
            </strong>
            <span>
              {emptyHint({ rx, mode, framesCount: frames.length, active, displayFrequency })}
            </span>
            {mode === 'live' &&
              !active &&
              !frames.length &&
              rx.backend === 'hackrf' &&
              rx.device &&
              !rx.device.available &&
              !rx.device.serials?.length && (
                <button className="text-button empty-action" onClick={onDemo}>
                  No HackRF found · try the demo
                </button>
              )}
          </div>
        )}
      </div>
      <div className="table-footer">
        <span>
          {filtered.length} of {frames.length} frames · {devices} sources · {errors} integrity
          errors <span className="divider-text">|</span>{' '}
          {mode === 'import' ? (
            'Imported capture'
          ) : (
            <label className="frame-history">
              Latest{' '}
              <select
                aria-label="Live frame history"
                title="How many of the newest live frames are kept. Older frames are discarded; long histories use more memory (large Wi-Fi frames about 12 kB each)."
                value={frameHistory}
                onChange={(e) => onFrameHistory(Number(e.target.value))}
              >
                {FRAME_HISTORY_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n.toLocaleString('en-US')}
                  </option>
                ))}
              </select>{' '}
              frames
            </label>
          )}
          {mode === 'live' && ` · ${packetDrops + queueDrops} delivery drops`}
        </span>
        <span>
          {selectedFrame
            ? `Selected #${selectedFrame.id} · ${selectedFrame.bytes.length} bytes`
            : 'No frame selected'}
        </span>
      </div>
    </section>
  );
}

/** What to do when the packet list is empty, for the current source and receiver. */
function emptyHint({
  rx,
  mode,
  framesCount,
  active,
  displayFrequency,
}: {
  rx: ReceiverSettings;
  mode: SourceMode;
  framesCount: number;
  active: boolean;
  displayFrequency: number;
}) {
  const { profile, sampleRate, customFormat, blePhy, esbSettings } = rx;
  const { decoder, channel, preset, connection, hasParser, ble } = rx.receiver;
  return mode === 'live'
    ? framesCount
      ? 'Try another address or integrity filter.'
      : !active
        ? 'Choose a channel and start the receiver, or open a saved capture.'
        : decoder === 'none'
          ? profile.id === 'wifi' || profile.id === 'lte' || profile.id === 'lora'
            ? 'No packet receiver is active at these settings. Check the channel, link direction and sample rate.'
            : profile.id === 'ble' && channel !== undefined && channel < 37
              ? `Enter the connection access address and CRC init to decode data on channel ${channel}.`
              : profile.id === 'dsrc' && preset
                ? preset.channel === 0
                  ? 'All DSRC channels need 20 MS/s; choose 20 MS/s or a single channel.'
                  : 'CEN DSRC needs 10, 16 or 20 MS/s; choose a higher sample rate.'
                : profile.id === 'rfid'
                  ? 'UHF RFID needs a reader carrier between 840 and 960 MHz.'
                  : profile.id === 'custom'
                    ? (customProblem(customFormat, sampleRate) ?? 'Custom formats need 1–6000 MHz.')
                    : profile.id === 'esb' && preset
                      ? 'Enter a 3–5 byte hex ESB address, or clear it for promiscuous reception.'
                      : 'Choose a supported decode channel or EnOcean PHY / band to enable decoding.'
          : decoder === 'gps'
            ? 'Acquiring GPS satellites. A complete LNAV subframe needs six seconds after synchronization; allow time for acquisition.'
            : decoder === 'lte'
              ? 'Searching for an LTE downlink cell and CRC-verified broadcast MIB.'
              : decoder === 'rfid'
                ? `Listening for an EPC Gen2 reader at ${displayFrequency.toFixed(3)} MHz and the tag replies it asks for. Receive-only; tags answer only while a reader is powering them, so place the antenna near the reader or the tags.`
                : decoder === 'dsrc'
                  ? `Listening for CEN DSRC downlink and uplink frames on ${channel === 0 ? 'all four channels (5797.5–5812.5 MHz)' : `channel ${channel} (${displayFrequency.toFixed(1)} MHz)`}. Receive-only; tolling traffic appears only near an active roadside unit.`
                  : decoder === 'custom'
                    ? `Listening for the custom format (${customFormatLabel(customFormat)}) at ${displayFrequency.toFixed(3)} MHz. Frames need at least 8 alternating preamble bits before the sync word; match bit rate, deviation and sync word to the transmitter.`
                    : decoder === 'esb'
                      ? `Listening for Nordic ESB at ${esbRateLabel(esbSettings!.rate)} on channel ${channel} (${displayFrequency.toFixed(0)} MHz)${esbSettings!.address ? ` for address ${esbSettings!.address.toUpperCase()}.` : '. Promiscuous: an address appears after two CRC-valid frames from it.'} Match the data rate and channel.`
                      : decoder === 'lora'
                        ? `Listening for LoRa at ${displayFrequency.toFixed(3)} MHz. Match bandwidth, sync word and chirp polarity; Auto listens for SF7–12.`
                        : decoder === 'enocean2'
                          ? `Listening for EnOcean ERP2 FSK telegrams at ${displayFrequency.toFixed(3)} MHz.`
                          : decoder === 'enocean'
                            ? 'Listening for EnOcean ERP1 ASK telegrams at 868.3 MHz. Adjust receiver gain to match the signal.'
                            : `Listening on channel ${channel}. ${decoder === 'ble' ? (connection ? `${blePhyLabel(blePhy)} data; fixed channel.` : `${blePhyLabel(ble.phy ?? '1m')} advertising.`) : decoder === 'wifi' ? 'Legacy DSSS/CCK and non-HT OFDM frames.' : '250 kbps O-QPSK frames.'} Match the transmitter channel and adjust receiver gain.`
    : framesCount
      ? 'Try another address or integrity filter.'
      : hasParser
        ? 'Open a PCAP or decode a raw hex frame.'
        : profile.id === 'wifi' ||
            profile.id === 'lte' ||
            profile.id === 'lora' ||
            profile.id === 'gps'
          ? 'No packet receiver is active at these settings. Check the channel, link direction and sample rate.'
          : 'This protocol is planned. Its tuning preset is available for spectrum analysis.';
}
