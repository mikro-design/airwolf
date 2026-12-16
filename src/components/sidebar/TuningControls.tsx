import {
  Bluetooth,
  Car,
  Check,
  Crosshair,
  Gauge,
  Tag,
  Hexagon,
  Leaf,
  Mouse,
  Network,
  Radio,
  RadioTower,
  Satellite,
  Signal,
  SlidersHorizontal,
  Waves,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import type { ReceiverSettings } from '../../hooks/useReceiverSettings';
import { profiles, type Profile } from '../../lib/protocols';
import { UWB_SAMPLE_RATE } from '../../lib/uwb';

/** One icon per receiver, so the chips can be told apart at a glance. */
const PROTOCOL_ICONS: Record<string, LucideIcon> = {
  gps: Satellite,
  wifi: Wifi,
  lte: RadioTower,
  nr: Signal,
  nbiot: Gauge,
  zigbee: Hexagon,
  ble: Bluetooth,
  dsrc: Car,
  rfid: Tag,
  esb: Mouse,
  '15p4': Network,
  uwb: Crosshair,
  enocean: Leaf,
  lora: Waves,
  custom: SlidersHorizontal,
};

// The protocols offered in the sidebar; the catalog lists every profile.
const SIDEBAR_PROTOCOLS = [
  'zigbee',
  'ble',
  '15p4',
  'esb',
  'dsrc',
  'rfid',
  'custom',
  'enocean',
  'wifi',
  'lte',
  'nr',
  'nbiot',
  'lora',
  'gps',
];

/** Protocol, center frequency, sample rate and decode channel. */
export default function TuningControls({
  rx,
  onProfile,
  onTune,
  onSampleRate,
}: {
  rx: ReceiverSettings;
  onProfile(profile: Profile): void;
  onTune(frequency: number): void;
  /** A sample rate chosen in the list; the spectrum restarts. */
  onSampleRate(rate: number): void;
}) {
  const { profile, backend, sampleRate } = rx;
  const { presets, preset, channel } = rx.receiver;
  return (
    <>
      <div className="sidebar-section-title">PROTOCOL</div>
      <div className="profile-buttons">
        {profiles
          .filter(
            (p) =>
              SIDEBAR_PROTOCOLS.includes(p.id) ||
              // UWB needs the FSW's 998.4 MS/s captures.
              (p.id === 'uwb' && (backend === 'fsw' || profile.id === 'uwb')),
          )
          .map((p) => (
            <button
              key={p.id}
              className={profile.id === p.id ? 'selected' : ''}
              onClick={() => onProfile(p)}
            >
              {(() => {
                const Icon = PROTOCOL_ICONS[p.id] ?? Radio;
                return <Icon size={14} aria-hidden />;
              })()}
              <span>{p.short}</span>
              {profile.id === p.id && <Check size={13} />}
            </button>
          ))}
      </div>
      <label className="control-label">
        Center frequency <span>MHz</span>
        <div className="frequency-input">
          <input
            aria-label="Center frequency MHz"
            value={rx.frequencyInput}
            onChange={(e) => rx.setFrequencyInput(e.target.value)}
            onBlur={() => onTune(Number(rx.frequencyInput))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          <Radio size={14} />
        </div>
      </label>
      <label className="control-label">
        Sample rate
        <select
          aria-label="Sample rate"
          value={sampleRate}
          onChange={(e) => onSampleRate(Number(e.target.value))}
        >
          {(profile.id === 'uwb' ? [UWB_SAMPLE_RATE] : [8, 10, 16, 20]).map((n) => (
            <option
              key={n}
              value={n}
              disabled={
                (profile.id === 'gps' && n !== 8) ||
                (profile.id === 'nr' && n !== 16 && n !== 20) ||
                (profile.id === 'dsrc' && (n === 8 || (channel === 0 && n !== 20)))
              }
            >
              {n.toFixed(1)} MS/s
            </option>
          ))}
        </select>
      </label>
      {!!presets.length && (
        <label className="control-label">
          {profile.id === 'enocean'
            ? 'PHY / band'
            : profile.id === 'wifi'
              ? 'Wi-Fi channel'
              : 'Decode channel'}
          <select
            aria-label={
              profile.id === 'enocean'
                ? 'PHY / band'
                : profile.id === 'wifi'
                  ? 'Wi-Fi channel'
                  : 'Decode channel'
            }
            value={preset?.value ?? ''}
            onChange={(e) => {
              const next = presets.find((p) => p.value === e.target.value);
              if (next && profile.id === 'dsrc' && next.channel === 0) rx.setSampleRate(20);
              if (next) onTune(next.frequency);
            }}
          >
            <option value="" disabled>
              Off channel · spectrum only
            </option>
            {presets.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
