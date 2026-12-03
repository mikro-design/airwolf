// Agent radio control (opt-in, through the data tee and MCP): checks an
// agent's arguments before the window applies them like the person's clicks.
import { parseEsbAddress } from './esb';
import { MAX_MARGIN_MS, flatMask, type MaskConfig } from './mask';
import { profiles } from './protocols';
import { bleFrequency } from './receiver';
import type { EsbRate } from './types';

export const SAMPLE_RATES = [8, 10, 16, 20];
/** Radios an agent may switch to; the FSW needs its LAN address set by the person. */
export const AGENT_RADIOS = ['hackrf', 'pluto'] as const;
export type AgentRadio = (typeof AGENT_RADIOS)[number];
const ESB_RATES: EsbRate[] = ['250k', '1m', '2m'];
/** BLE data channels 0-36 by frequency (advertising channels excluded). */
const BLE_DATA_MHZ = Array.from({ length: 37 }, (_, c) => bleFrequency(c)!);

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
  radio?: AgentRadio;
  /** ESB settings as the ESB panel holds them; address '' is promiscuous. */
  esb?: { rate?: EsbRate; address?: string; crc?: 1 | 2 };
  /** A BLE connection's access address and CRC init (hex), or null to clear. */
  bleConnection?: { address: string; crcInit: string } | null;
}

/** The settings an agent's change is checked against. */
export interface AgentContext {
  currentProtocol?: string;
  frequency?: number;
  esb?: { rate: EsbRate; address: string; crc: 1 | 2 };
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
  currentBackend: 'hackrf' | 'pluto' | 'fsw',
  context: string | AgentContext = {},
): ReceiverChange {
  const ctx = typeof context === 'string' ? { currentProtocol: context } : context;
  const currentProtocol = ctx.currentProtocol;
  only(args, [
    'radio',
    'protocol',
    'frequency_mhz',
    'sample_rate_msps',
    'lna_db',
    'vga_db',
    'amp',
    'esb_rate',
    'esb_address',
    'esb_crc',
    'ble_access_address',
    'ble_crc_init',
  ]);
  const out: ReceiverChange = {};
  if (args.radio !== undefined) {
    if (typeof args.radio !== 'string' || !(AGENT_RADIOS as readonly string[]).includes(args.radio))
      throw new Error(`radio must be one of ${AGENT_RADIOS.join(', ')}`);
    out.radio = args.radio as AgentRadio;
  }
  const backend = out.radio ?? currentBackend;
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
  const protocol = out.protocol ?? currentProtocol;
  const esbKeys = ['esb_rate', 'esb_address', 'esb_crc'].filter((k) => args[k] !== undefined);
  if (esbKeys.length) {
    if (protocol !== 'esb') throw new Error(`${esbKeys.join(', ')} apply to the esb protocol`);
    const esb: NonNullable<ReceiverChange['esb']> = {};
    if (args.esb_rate !== undefined) {
      if (!ESB_RATES.includes(args.esb_rate as EsbRate))
        throw new Error(`esb_rate must be one of ${ESB_RATES.join(', ')}`);
      esb.rate = args.esb_rate as EsbRate;
    }
    if (args.esb_address !== undefined) {
      const parsed =
        typeof args.esb_address === 'string' ? parseEsbAddress(args.esb_address) : null;
      if (parsed === null)
        throw new Error('esb_address must be 3 to 5 bytes of hex, or "" to receive any address');
      esb.address = parsed ?? '';
    }
    if (args.esb_crc !== undefined) {
      if (args.esb_crc !== 1 && args.esb_crc !== 2) throw new Error('esb_crc must be 1 or 2');
      esb.crc = args.esb_crc;
    }
    // CRC-8 passes noise too often to find addresses: it needs a known address.
    const address = esb.address ?? ctx.esb?.address ?? '';
    if ((esb.crc ?? ctx.esb?.crc) === 1 && !address)
      throw new Error('esb_crc 1 needs esb_address: any-address reception uses CRC-16');
    out.esb = esb;
  }
  if (args.ble_access_address !== undefined || args.ble_crc_init !== undefined) {
    if (protocol !== 'ble') throw new Error('ble_access_address and ble_crc_init apply to ble');
    const aa = typeof args.ble_access_address === 'string' ? args.ble_access_address : undefined;
    const init = typeof args.ble_crc_init === 'string' ? args.ble_crc_init : undefined;
    if (aa === undefined || init === undefined)
      throw new Error('Give ble_access_address and ble_crc_init together, as hex strings');
    const a = aa.trim().replace(/^0x/i, ''),
      c = init.trim().replace(/^0x/i, '');
    if (!a && !c) out.bleConnection = null;
    else {
      if (!/^[\da-f]{8}$/i.test(a)) throw new Error('ble_access_address must be 8 hex digits');
      if (!/^[\da-f]{6}$/i.test(c)) throw new Error('ble_crc_init must be 6 hex digits');
      if (a.toLowerCase() === '8e89bed6')
        throw new Error('8E89BED6 is the advertising access address: choose a connection');
      const mhz = out.frequency ?? ctx.frequency;
      if (mhz === undefined || !BLE_DATA_MHZ.includes(mhz))
        throw new Error(
          'A connection is received on a BLE data channel (0-36): give frequency_mhz too, e.g. 2424 for channel 10',
        );
      out.bleConnection = { address: a.toUpperCase(), crcInit: c.toUpperCase() };
    }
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
