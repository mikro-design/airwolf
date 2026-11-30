import { Activity, Antenna, BookOpen, FileCode2, FolderOpen, X } from 'lucide-react';
import { buildRevision } from '../lib/build';
import type { Protocol } from '../lib/types';

/** Frame lab: decode one raw frame from hex bytes. */
export function HexFrameDialog({
  input,
  protocol,
  error,
  onInput,
  onProtocol,
  onDecode,
  onClose,
}: {
  input: string;
  protocol: Protocol;
  error: string;
  onInput(value: string): void;
  onProtocol(protocol: Protocol): void;
  onDecode(): void;
  onClose(): void;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal small-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hex-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">FRAME LAB</span>
            <h2 id="hex-title">Decode raw bytes</h2>
          </div>
          <button className="icon-button" aria-label="Close raw frame decoder" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p>
          802.15.4: MAC frame including FCS. BLE: dewhitened access address, advertising or data
          PDU, and CRC. Data CRC needs connection context. EnOcean: raw ERP1 subtelegram including
          HASH. ERP2: length byte + radio data, including CRC when present. No preamble.
        </p>
        <select
          aria-label="Raw frame protocol"
          value={protocol}
          onChange={(e) => onProtocol(e.target.value as Protocol)}
        >
          <option value="zigbee">Zigbee over IEEE 802.15.4</option>
          <option value="15p4">IEEE 802.15.4 MAC</option>
          <option value="ble">BLE link layer</option>
          <option value="enocean">EnOcean ERP1 radio subtelegram</option>
          <option value="enocean2">EnOcean ERP2 length + radio data</option>
        </select>
        <textarea
          autoFocus
          value={input}
          onChange={(e) => onInput(e.target.value)}
          placeholder="61 88 01 CD AB 00 00 41 19 …"
          aria-label="Frame hex bytes"
        />
        <p className="error">{error}</p>
        <button className="button primary" onClick={onDecode}>
          <FileCode2 size={15} /> Decode frame
        </button>
      </section>
    </div>
  );
}

/** Workspace help, with the build revision. */
export function HelpDialog({ onClose }: { onClose(): void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal small-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow" aria-label="Airwolf build">
              AIRWOLF 0.1 · {buildRevision}
            </span>
            <h2 id="help-title">A closer look at the air.</h2>
          </div>
          <button className="icon-button" aria-label="Close help" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="help-step">
          <Activity size={20} />
          <div>
            <strong>Explore a demo</strong>
            <p>
              Run synthetic packets, switch to Frames to see the field layout, and select fields to
              highlight their bytes.
            </p>
          </div>
        </div>
        <div className="help-step">
          <FolderOpen size={20} />
          <div>
            <strong>Bring your captures</strong>
            <p>
              Open supported PCAP captures or enter raw frame bytes. Select a frame to inspect its
              decoded layers and byte ranges. Zigbee keys can authenticate and decrypt supported
              secured frames; other encrypted payloads remain opaque.
            </p>
          </div>
        </div>
        <div className="help-step">
          <Antenna size={20} />
          <div>
            <strong>Connect a receiver</strong>
            <p>
              Connect your receiver and select HackRF One or Pluto+ as the input source. Choose a
              decode channel, then start the receiver. Experimental native decoders support BLE 1M
              advertisements, fixed-channel BLE 1M / 2M / Coded data, 2.4 GHz 802.15.4 O-QPSK, and
              EnOcean ERP1 / ERP2. Receiver changes briefly restart reception.
            </p>
          </div>
        </div>
        <div className="help-step">
          <BookOpen size={20} />
          <div>
            <strong>Track protocol support</strong>
            <p>
              The catalog lists decoder availability for each protocol. The parsers cover limited
              frame formats with experimental live reception; remaining protocols are planned.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
