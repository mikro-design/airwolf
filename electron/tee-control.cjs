// Radio control over the data tee: opt-in, off by default. A client's control
// request is passed to the Airwolf window, which applies it through the same
// code paths as the person's own clicks, so the window always shows what an
// agent set and the person can take over at any moment. Airwolf only
// receives: nothing here can transmit.
'use strict';

const ACTIONS = [
  'state',
  'set_receiver',
  'start_receiver',
  'stop_receiver',
  'record_iq',
  'set_mask',
  'start_discovery',
  'stop_discovery',
];
const OFF =
  'Radio control is off. Ask the person to turn on "Allow agents to control the radio" in Airwolf\'s Data tee panel (left sidebar).';

function createControl({ send, ready, timeoutMs = 20000 }) {
  let allowed = false;
  let next = 0;
  const pending = new Map();
  async function request({ action, args }) {
    if (!ACTIONS.includes(action))
      throw new Error(`Unknown control action. Actions: ${ACTIONS.join(', ')}`);
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args)))
      throw new Error('Control arguments are an object');
    if (JSON.stringify(args ?? {}).length > 4096)
      throw new Error('Control arguments are too large');
    // Reading the settings is harmless; changing anything needs the opt-in.
    if (action !== 'state' && !allowed) throw new Error(OFF);
    if (!ready()) throw new Error('The Airwolf window is not ready');
    const id = ++next;
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The Airwolf window did not answer'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ id, action, args: args ?? {} });
    });
    return action === 'state' ? { ...result, controlAllowed: allowed } : result;
  }
  // The window's answer to request `id`: {result} or {error}.
  function settle(id, outcome) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    if (outcome && typeof outcome === 'object' && typeof outcome.error === 'string')
      p.reject(new Error(outcome.error.slice(0, 1000)));
    else p.resolve(outcome?.result ?? null);
  }
  return {
    request,
    settle,
    get allowed() {
      return allowed;
    },
    setAllowed(value) {
      allowed = value === true;
    },
  };
}

module.exports = { createControl, ACTIONS, OFF };
