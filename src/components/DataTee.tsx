import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TeeState } from '../lib/types';

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command that registers the Airwolf MCP server with Claude Code. */
export function claudeMcpCommand(mcp: NonNullable<TeeState['mcp']>) {
  const env = Object.entries(mcp.env).map(([k, v]) => `-e ${k}=${quote(v)}`);
  return ['claude mcp add airwolf', ...env, '--', quote(mcp.command), ...mcp.args.map(quote)].join(
    ' ',
  );
}

// Data tee: stream decoded packets, spectrum, sweeps, Discovery findings and
// IQ take state to local programs, and to agents through the MCP server.
export default function DataTee({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<TeeState | null>(null),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const bridge = window.tee;
    if (!bridge) return;
    const off = bridge.onState(setState);
    bridge.state().then(setState, (e: Error) => setFailure(e.message));
    return off;
  }, []);
  async function toggle() {
    const bridge = window.tee;
    if (!bridge || !state) return;
    setBusy(true);
    setFailure(null);
    try {
      setState(await (state.enabled ? bridge.disable() : bridge.enable()));
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleControl() {
    const bridge = window.tee;
    if (!bridge?.allowControl || !state) return;
    setBusy(true);
    setFailure(null);
    try {
      setState(await bridge.allowControl(!state.control));
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const error = failure ?? state?.error;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal tee-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tee-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">LOCAL OUTPUT</span>
            <h2 id="tee-title">Data tee</h2>
            <p>
              Stream what Airwolf receives to scripts and agents on this computer while it runs.
            </p>
          </div>
          <button className="icon-button" aria-label="Close data tee" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        {!window.tee ? (
          <p className="tuning-note">The data tee is available in the desktop app.</p>
        ) : (
          <div className="tee-body">
            <label className="tee-switch">
              <input
                type="checkbox"
                aria-label="Data tee"
                checked={!!state?.enabled}
                disabled={!state || busy}
                onChange={() => void toggle()}
              />
              <span>
                Stream to local programs{' '}
                <span className="muted">
                  {state?.enabled
                    ? `· on · ${state.clients} client${state.clients === 1 ? '' : 's'} connected`
                    : '· off'}
                </span>
              </span>
            </label>
            {state && window.tee.allowControl && (
              <>
                <label className="tee-switch">
                  <input
                    type="checkbox"
                    aria-label="Allow agents to control the radio"
                    checked={!!state.control}
                    disabled={busy}
                    onChange={() => void toggleControl()}
                  />
                  <span>
                    Allow agents to control the radio{' '}
                    <span className="muted">{state.control ? '· allowed' : '· off'}</span>
                  </span>
                </label>
                <p className="tuning-note">
                  Off by default. When on, a connected program or agent can choose the protocol,
                  frequency, sample rate and HackRF gains, start and stop the receiver, record IQ
                  takes and arm a mask trigger, exactly as these controls do. Every change shows in
                  this window and in the notice bar, and your own changes always take effect. It
                  cannot transmit: Airwolf only receives. Anyone who can use your account on this
                  computer can reach the socket.
                </p>
              </>
            )}
            {error && (
              <p className="tuning-note tee-error" role="alert">
                {error}
              </p>
            )}
            {state && (
              <>
                <p className="tuning-note">
                  Every decoded packet (live from any radio, or replayed from IQ), receiver status,
                  IQ take changes and Discovery reports go to each connected program; spectrum and
                  sweep frames on request. One JSON object per line on the socket below, readable
                  only by your user account. Clients cannot tune or start the radio unless you allow
                  agent control above. Decrypted payloads and keys are never sent. A program that
                  cannot keep up loses packets (it is told how many), never slowing the receiver.
                </p>
                <div className="control-label">Socket</div>
                <code className="tee-code" aria-label="Tee socket">
                  {state.path}
                </code>
                {state.mcp && (
                  <>
                    <div className="control-label">MCP server for Claude Code</div>
                    <code className="tee-code" aria-label="MCP command">
                      {claudeMcpCommand(state.mcp)}
                    </code>
                    <p className="tuning-note">
                      Run this once in a terminal. The agent can then list recent packets, wait for
                      new ones, read spectrum peaks and Discovery findings, and export IQ from takes
                      to Airwolf&apos;s tee-exports folder. Its help tool tells it what Airwolf is
                      doing and what to ask you to change: you still tune and start the radio here.
                    </p>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
