// The device inventory: every transmitter a decoder heard in a valid frame,
// one row each, like an nmap host list. A row opens its details: each field
// says whether it was decoded, looked up in a vendor table, or inferred.
import { Fragment, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react';
import { seenAgo } from '../../lib/activity-report';
import type { DiscoveryState } from '../../lib/discovery';
import type { SurveyResult, SurveyTarget } from '../../lib/forensics';
import type { Device } from '../../lib/inventory';

const PROTOCOLS: Record<string, string> = {
  wifi: 'Wi-Fi',
  ble: 'BLE',
  zigbee: 'Zigbee',
  '15p4': '802.15.4',
  lora: 'LoRa',
  lte: 'LTE',
  nr: '5G NR',
  gps: 'GPS',
  esb: 'ESB',
};
export const protocolLabel = (p: string) => PROTOCOLS[p] ?? p;

type Sort = 'protocol' | 'level' | 'lastSeen' | 'frames';
const SORTS: { value: Sort; label: string }[] = [
  { value: 'protocol', label: 'Protocol' },
  { value: 'level', label: 'Level' },
  { value: 'lastSeen', label: 'Last seen' },
  { value: 'frames', label: 'Frames' },
];

// One empty list, so the memos below do not recompute on every render.
const noDevices: Device[] = [];

function levelText(d: Device) {
  if (!d.level) return '—';
  const v = d.level.best.toFixed(d.level.kind === 'C/N0 dB-Hz' ? 0 : 1);
  return d.level.kind === 'RSRP dBFS'
    ? `RSRP ${v} dBFS`
    : d.level.kind === 'C/N0 dB-Hz'
      ? `C/N0 ${v}`
      : d.level.kind === 'frame dBFS'
        ? `${v} dBFS`
        : `${v} dBFS ch.`;
}

/** The decoder tuning that heard a device, for opening it in Live analysis. */
function tuningFor(d: Device, results: Map<string, SurveyResult>): SurveyTarget | undefined {
  for (const r of results.values())
    if (
      r.config.decoder === d.protocol &&
      d.frequenciesMHz.includes(Math.round(r.config.frequency * 10) / 10)
    )
      return r;
}

export default function DeviceInventory({
  state,
  onOpen,
  changes,
}: {
  state: DiscoveryState | null;
  onOpen(target: SurveyTarget): void;
  /** Since the baseline, by device key: "New" or "Changed". */
  changes?: Map<string, string>;
}) {
  const [protocol, setProtocol] = useState('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('protocol');
  const [open, setOpen] = useState<string | null>(null);
  const devices = state?.devices ?? noDevices;
  const latest = devices.reduce((m, d) => Math.max(m, d.lastSeen), 0);
  const protocols = useMemo(() => [...new Set(devices.map((d) => d.protocol))].sort(), [devices]);
  const listed = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = devices.filter(
      (d) =>
        (protocol === 'all' || d.protocol === protocol) &&
        (!q ||
          [
            d.address,
            d.name,
            d.vendor?.name,
            d.role,
            ...Object.values(d.details).map((v) => v.value),
          ]
            .filter(Boolean)
            .some((t) => t!.toLowerCase().includes(q))),
    );
    return shown.sort((a, b) =>
      sort === 'level'
        ? (b.level?.best ?? -Infinity) - (a.level?.best ?? -Infinity)
        : sort === 'lastSeen'
          ? b.lastSeen - a.lastSeen
          : sort === 'frames'
            ? b.frames - a.frames
            : a.protocol.localeCompare(b.protocol) || a.address.localeCompare(b.address),
    );
  }, [devices, protocol, query, sort]);
  if (!state) return null;
  return (
    <section className="device-inventory" aria-label="Devices">
      <h3>
        Devices <span className="muted">· {devices.length} heard in valid frames</span>
      </h3>
      {devices.length > 0 && (
        <div className="forensics-filters">
          <label>
            Protocol{' '}
            <select
              aria-label="Device protocol"
              value={protocol}
              onChange={(e) => setProtocol(e.target.value)}
            >
              <option value="all">All</option>
              {protocols.map((p) => (
                <option key={p} value={p}>
                  {protocolLabel(p)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Sort{' '}
            <select
              aria-label="Device sort"
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
            >
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Filter{' '}
            <input
              type="search"
              aria-label="Device filter"
              value={query}
              placeholder="name, address, vendor…"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <span>
            {listed.length} of {devices.length} shown
          </span>
        </div>
      )}
      {devices.length > 0 ? (
        <div className="forensics-results">
          <table aria-label="Device inventory">
            <thead>
              <tr>
                <th>Protocol</th>
                <th>Name / address</th>
                <th>Vendor</th>
                <th>Role</th>
                <th>Channel</th>
                <th>Level</th>
                <th>Last seen</th>
                <th>Frames</th>
              </tr>
            </thead>
            <tbody>
              {listed.map((d) => {
                const expanded = open === d.key;
                const target = tuningFor(d, state.results);
                return (
                  <Fragment key={d.key}>
                    <tr className={expanded ? 'selected' : undefined}>
                      <td>
                        {protocolLabel(d.protocol)}
                        {changes?.get(d.key) && (
                          <span className="device-change"> {changes.get(d.key)}</span>
                        )}
                      </td>
                      <td>
                        <button
                          className="text-button"
                          aria-expanded={expanded}
                          aria-label={`Details of ${d.name ?? d.address}`}
                          onClick={() => setOpen(expanded ? null : d.key)}
                        >
                          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          {d.name ? (
                            <>
                              {d.name} <span className="muted">{d.address}</span>
                            </>
                          ) : (
                            d.address
                          )}
                        </button>
                      </td>
                      <td>{d.vendor?.name ?? '—'}</td>
                      <td>{d.role}</td>
                      <td>{d.channels.join(', ') || '—'}</td>
                      <td>{levelText(d)}</td>
                      <td>{seenAgo(d.lastSeen, latest)}</td>
                      <td>{d.frames}</td>
                    </tr>
                    {expanded && (
                      <tr className="device-details">
                        <td colSpan={8}>
                          <dl>
                            <dt>Identity</dt>
                            <dd>
                              {d.address} <span className="muted">(decoded)</span>
                            </dd>
                            {d.vendor && (
                              <>
                                <dt>Vendor</dt>
                                <dd>
                                  {d.vendor.name}{' '}
                                  <span className="muted">
                                    (lookup:{' '}
                                    {d.vendor.source === 'oui'
                                      ? 'IEEE MAC registry'
                                      : 'Bluetooth SIG company ID'}
                                    )
                                  </span>
                                </dd>
                              </>
                            )}
                            {Object.entries(d.details).map(([k, v]) => (
                              <Fragment key={k}>
                                <dt>{k}</dt>
                                <dd>
                                  {v.value}{' '}
                                  {v.source !== 'decoded' && (
                                    <span className="muted">({v.source})</span>
                                  )}
                                </dd>
                              </Fragment>
                            ))}
                            <dt>Frequencies</dt>
                            <dd>{d.frequenciesMHz.map((f) => `${f} MHz`).join(', ')}</dd>
                            {d.level && (
                              <>
                                <dt>Level</dt>
                                <dd>
                                  best {d.level.best.toFixed(1)}, last {d.level.last.toFixed(1)}{' '}
                                  {d.level.kind}
                                  {d.level.kind === 'frame dBFS' && (
                                    <span className="muted">
                                      {' '}
                                      (mean power over its own frames, across the whole sampled
                                      band)
                                    </span>
                                  )}
                                  {d.level.kind === 'channel dBFS' && (
                                    <span className="muted">
                                      {' '}
                                      (the tuned channel's peak while heard, not this device alone)
                                    </span>
                                  )}
                                </dd>
                              </>
                            )}
                            <dt>Seen</dt>
                            <dd>
                              {new Date(d.firstSeen).toLocaleTimeString()} –{' '}
                              {new Date(d.lastSeen).toLocaleTimeString()}, {d.frames} valid{' '}
                              {d.frames === 1 ? 'frame' : 'frames'}
                            </dd>
                            {d.links?.length ? (
                              <>
                                <dt>Related</dt>
                                <dd>{d.links.map((k) => k.replace(/^[^:]+:/, '')).join(', ')}</dd>
                              </>
                            ) : null}
                          </dl>
                          {target && (
                            <button
                              className="text-button"
                              aria-label={`Open ${d.name ?? d.address} in Live analysis`}
                              onClick={() => onOpen(target)}
                            >
                              <ArrowUpRight size={14} /> Open in Live analysis
                            </button>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="findings-empty">
          {state.phase === 'sweeping'
            ? 'Devices are listed once the decoders hear valid frames, after the sweep.'
            : state.phase === 'verifying'
              ? 'Listening; each device appears as soon as a valid frame names it.'
              : 'No device was named in a valid frame.'}
        </p>
      )}
    </section>
  );
}
