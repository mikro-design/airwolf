// Agent radio control (opt-in, through the data tee and MCP): checks an
// agent's arguments before the window applies them like the person's clicks.
import { MAX_MARGIN_MS, flatMask, type MaskConfig } from './mask';
import { profiles } from './protocols';

export const SAMPLE_RATES = [8, 10, 16, 20];

/** Protocols an agent may choose: every profile with a receiver. */
export const agentProtocols = () =>
  profiles.filter((p) => p.readiness !== 'Planned').map((p) => p.id);

export interface ReceiverChange {
  protocol?: string;
  frequency?: number;
  sampleRate?: number;
  lna?: number;
  vga?: number;
  amp?: boolean;
}

function only(args: Record<string, unknown>, keys: string[]) {
  const unknown = Object.keys(args).filter((k) => !keys.includes(k));
  if (unknown.length)
    throw new Error(`Unknown argument ${unknown[0]}. Arguments: ${keys.join(', ')}`);
}
const number = (v: unknown, name: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
};

export function receiverChange(
  args: Record<string, unknown>,
  backend: 'hackrf' | 'pluto' | 'fsw',
  currentProtocol?: string,
): ReceiverChange {
  only(args, ['protocol', 'frequency_mhz', 'sample_rate_msps', 'lna_db', 'vga_db', 'amp']);
  const out: ReceiverChange = {};
  if (args.protocol !== undefined) {
    if (typeof args.protocol !== 'string' || !agentProtocols().includes(args.protocol))
      throw new Error(`protocol must be one of ${agentProtocols().join(', ')}`);
    out.protocol = args.protocol;
  }
  if (args.frequency_mhz !== undefined) {
    const f = number(args.frequency_mhz, 'frequency_mhz');
    // UWB channels reach 9984 MHz: the limit follows the protocol in effect.
    const highest = (out.protocol ?? currentProtocol) === 'uwb' ? 10000 : 6000;
    if (f < 1 || f > highest) throw new Error(`frequency_mhz must be 1 to ${highest}`);
    out.frequency = f;
  }
  if (args.sample_rate_msps !== undefined) {
    const r = number(args.sample_rate_msps, 'sample_rate_msps');
    if (!SAMPLE_RATES.includes(r))
      throw new Error(`sample_rate_msps must be one of ${SAMPLE_RATES.join(', ')}`);
    out.sampleRate = r;
  }
  const hackrfOnly = ['lna_db', 'vga_db', 'amp'].filter((k) => args[k] !== undefined);
  if (hackrfOnly.length && backend !== 'hackrf')
    throw new Error(`${hackrfOnly.join(', ')} apply to a HackRF; this receiver is a ${backend}`);
  if (args.lna_db !== undefined) {
    const v = number(args.lna_db, 'lna_db');
    if (v < 0 || v > 40 || v % 8) throw new Error('lna_db must be 0 to 40 in steps of 8');
    out.lna = v;
  }
  if (args.vga_db !== undefined) {
    const v = number(args.vga_db, 'vga_db');
    if (v < 0 || v > 62 || v % 2) throw new Error('vga_db must be 0 to 62 in steps of 2');
    out.vga = v;
  }
  if (args.amp !== undefined) {
    if (typeof args.amp !== 'boolean') throw new Error('amp must be true or false');
    out.amp = args.amp;
  }
  if (!Object.keys(out).length) throw new Error('Nothing to change');
  return out;
}

/** A flat mask from the agent's level and band (default: the sampled band). */
export function maskChange(
  args: Record<string, unknown>,
  frequency: number,
  sampleRate: number,
): MaskConfig | null {
  only(args, ['off', 'level_dbfs', 'low_mhz', 'high_mhz', 'pre_ms', 'post_ms']);
  if (args.off === true) {
    if (Object.keys(args).length > 1) throw new Error('off takes no other arguments');
    return null;
  }
  const level = number(args.level_dbfs, 'level_dbfs');
  if (level < -200 || level > 50) throw new Error('level_dbfs must be -200 to 50');
  const low =
    args.low_mhz === undefined ? frequency - sampleRate / 2 : number(args.low_mhz, 'low_mhz');
  const high =
    args.high_mhz === undefined ? frequency + sampleRate / 2 : number(args.high_mhz, 'high_mhz');
  const margin = (key: string, fallback: number) => {
    const v = args[key] === undefined ? fallback : number(args[key], key);
    if (v < 0 || v > MAX_MARGIN_MS) throw new Error(`${key} must be 0 to ${MAX_MARGIN_MS}`);
    return v;
  };
  return {
    points: flatMask(low, high, level),
    preMs: margin('pre_ms', 20),
    postMs: margin('post_ms', 80),
  };
}

export function recordSeconds(args: Record<string, unknown>) {
  only(args, ['seconds']);
  const s = number(args.seconds, 'seconds');
  if (s <= 0 || s > 60) throw new Error('seconds must be more than 0 and at most 60');
  return s;
}
