import {
  Activity,
  Antenna,
  BookOpen,
  FileCode2,
  FolderOpen,
  Keyboard,
  Search,
  X,
} from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { updates, type UpdateState } from '../lib/updates';
import { buildRevision } from '../lib/build';
import { FRAME_HISTORY_OPTIONS } from '../lib/frame-history';
import { settings } from '../lib/settings';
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
              Without a radio, choose <b>Input source → Demo</b> and <b>Run demo</b>. Switch to
              Frames to see the field layout, and select fields to highlight their bytes.
            </p>
          </div>
        </div>
        <div className="help-step">
          <Search size={20} />
          <div>
            <strong>Find what is around you</strong>
            <p>
              <b>Discovery</b> sweeps the bands, lets the decoders confirm what it finds and lists
              the devices, networks and cells it heard. Open any of them in Live analysis.
            </p>
          </div>
        </div>
        <div className="help-step">
          <Antenna size={20} />
          <div>
            <strong>Receive live</strong>
            <p>
              Connect a HackRF One, Pluto+ or R&amp;S FSW and choose it as the input source. Pick a
              protocol and channel, then start the receiver. Receiver changes briefly restart
              reception. <b>IQ Capture</b> records the original samples, so a frame can be replayed,
              inspected and exported as SigMF.
            </p>
          </div>
        </div>
        <div className="help-step">
          <FolderOpen size={20} />
          <div>
            <strong>Bring your captures</strong>
            <p>
              Open PCAP or PCAPNG captures, or decode raw frame bytes. Zigbee and LoRaWAN 1.0.x keys
              can authenticate and decrypt supported frames; other encrypted payloads stay opaque.
            </p>
          </div>
        </div>
        <div className="help-step">
          <BookOpen size={20} />
          <div>
            <strong>What each receiver decodes</strong>
            <p>
              The <b>Protocol catalog</b> lists every receiver, what it decodes and how it has been
              tested: on real air, or with generated signals only. Planned entries have no receiver
              yet. The user guide ships with the app.
            </p>
          </div>
        </div>
        <div className="help-step">
          <Keyboard size={20} />
          <div>
            <strong>Keyboard</strong>
            <p>
              With <kbd>Ctrl</kbd> (<kbd>⌘</kbd> on a Mac): <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd>{' '}
              switch to Live analysis, Discovery and IQ Capture · <kbd>Enter</kbd> starts or stops
              the receiver or scan · <kbd>O</kbd> opens a capture · <kbd>E</kbd> exports the visible
              packets · <kbd>K</kbd> filters packets · <kbd>,</kbd> opens Settings. In the packet
              list, <kbd>↑</kbd> <kbd>↓</kbd> move the selection. <kbd>Esc</kbd> closes a dialog.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Preferences kept between launches. */
function updateStatus(state: UpdateState): string {
  switch (state.status) {
    case 'checking':
      return 'Checking…';
    case 'current':
      return `${state.current} is the latest release.`;
    case 'available':
      return `${state.latest} is available.`;
    case 'failed':
      return `Last check failed: ${state.message}.`;
    default:
      return '';
  }
}

export function SettingsDialog({
  frameHistory,
  onFrameHistory,
  onTee,
  onHelp,
  onClose,
}: {
  frameHistory: number;
  onFrameHistory(limit: number): void;
  onTee?: () => void;
  onHelp(): void;
  onClose(): void;
}) {
  const intro = useSyncExternalStore(settings.subscribe, settings.intro);
  const bandPlan = useSyncExternalStore(settings.subscribe, settings.bandPlan);
  const updateCheck = useSyncExternalStore(settings.subscribe, settings.updateCheck);
  const update = useSyncExternalStore(updates.subscribe, updates.state);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal small-modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">AIRWOLF 0.1</span>
            <h2 id="settings-title">Settings</h2>
          </div>
          <button className="icon-button" aria-label="Close settings" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="settings-list">
          <label className="settings-row">
            <span>
              <b>Live frame history</b>
              <small>
                How many of the newest live frames are kept. Older frames are discarded; long
                histories use more memory (large Wi-Fi frames about 12 kB each).
              </small>
            </span>
            <select
              aria-label="Live frame history setting"
              value={frameHistory}
              onChange={(e) => onFrameHistory(Number(e.target.value))}
            >
              {FRAME_HISTORY_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString('en-US')} frames
                </option>
              ))}
            </select>
          </label>
          <label className="settings-row">
            <span>
              <b>Band plan</b>
              <small>
                The allocation table Discovery names unconfirmed signals by, and whose LTE bands it
                searches.
              </small>
            </span>
            <select
              aria-label="Band plan setting"
              value={bandPlan}
              onChange={(e) => settings.setBandPlan(e.target.value as 'EU' | 'US')}
            >
              <option value="EU">Europe</option>
              <option value="US">United States</option>
            </select>
          </label>
          <label className="settings-row">
            <span>
              <b>Intro at launch</b>
              <small>The short animation when Airwolf opens. Esc always skips it.</small>
            </span>
            <input
              type="checkbox"
              aria-label="Play the intro at launch"
              checked={intro}
              onChange={(e) => settings.setIntro(e.target.checked)}
            />
          </label>
          {updates.supported() && (
            <div className="settings-row">
              <span>
                <b>Check for new versions</b>
                <small>
                  At launch, asks GitHub for the latest release. Nothing is downloaded or sent
                  besides the request. {updateStatus(update)}{' '}
                  <button
                    className="text-button"
                    disabled={update.status === 'checking'}
                    onClick={() => void updates.check()}
                  >
                    Check now
                  </button>
                </small>
              </span>
              <input
                type="checkbox"
                aria-label="Check for new versions at launch"
                checked={updateCheck}
                onChange={(e) => settings.setUpdateCheck(e.target.checked)}
              />
            </div>
          )}
          <p className="settings-more">
            Zoom the whole window with <kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>+</kbd> and <kbd>−</kbd>.{' '}
            {onTee && (
              <>
                Streaming to local programs and agent control are in{' '}
                <button className="text-button" onClick={onTee}>
                  Data tee
                </button>
                .{' '}
              </>
            )}
            Shortcuts are listed in{' '}
            <button className="text-button" onClick={onHelp}>
              Help
            </button>
            .
          </p>
        </div>
      </section>
    </div>
  );
}
