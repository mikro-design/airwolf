// Report a problem: the summary keeps what helps diagnose and leaves out what
// identifies a person, a device or traffic.
import { describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import {
  diagnosticReport,
  recentProblems,
  recordProblem,
  redact,
  type MainDiagnostics,
  type WindowDiagnostics,
} from '../src/lib/diagnostics';
const require = createRequire(import.meta.url);
const { collectDiagnostics, issueUrl, WORKERS } = require('../electron/diagnostics.cjs');

const view: WindowDiagnostics = {
  build: 'v0.1.0-preview.3-24-g3ddf262',
  workspace: 'Live analysis',
  source: 'live',
  backend: 'hackrf',
  protocol: 'BLE',
  frequencyMHz: 2402,
  sampleRateMSps: 4,
  receiver: { state: 'error', message: 'HackRF 0000000000000000457863c82b1e6d4f is busy' },
  frames: 12,
  viewport: '1280×800',
};
const main: MainDiagnostics = {
  version: '0.1.0-preview.3',
  packaged: true,
  electron: '40.0.0',
  chrome: '144.0',
  node: '24.1.0',
  platform: 'darwin',
  release: '27.2.0',
  arch: 'arm64',
  cpu: 'Apple M3',
  memoryGb: 24,
  workers: { 'airwolf-radio': true, 'airwolf-decode': false },
};

describe('redact', () => {
  test.each([
    ['open /Users/alice/captures/x.pcap failed', 'open /Users/…/captures/x.pcap failed'],
    ['C:\\Users\\bob\\AppData\\x', 'C:\\Users\\…\\AppData\\x'],
    ['/home/carol/.config/airwolf', '/home/…/.config/airwolf'],
    ['Pluto at ip:192.168.2.1 timed out', 'Pluto at [uri] timed out'],
    ['Pluto at usb:1.12.5 lost', 'Pluto at [uri] lost'],
    ['FSW 10.0.0.7 refused', 'FSW [address] refused'],
    ['device c4:7c:8d:6a:12:34 seen', 'device [address] seen'],
    ['serial 0000000000000000457863c82b1e6d4f', 'serial [hex]'],
    ['payload 0x0201061aff4c00', 'payload [hex]'],
  ])('%s', (input, output) => expect(redact(input)).toBe(output));
  test('keeps ordinary numbers and words', () => {
    const text = 'Sample rate 20 MS/s at 2402 MHz dropped 1234 samples (error 5)';
    expect(redact(text)).toBe(text);
  });
});

describe('diagnosticReport', () => {
  test('describes build, system, receiver and missing programs', () => {
    const report = diagnosticReport(main, view, []);
    expect(report).toContain(
      'Build: v0.1.0-preview.3-24-g3ddf262 (version 0.1.0-preview.3, installed)',
    );
    expect(report).toContain('System: darwin 27.2.0 arm64, Apple M3, 24 GB');
    expect(report).toContain('Native programs: 2 bundled, missing: airwolf-decode');
    expect(report).toContain('Receiver: hackrf, BLE, 2402 MHz, 4 MS/s');
    expect(report).toContain('Receiver state: error: HackRF [hex] is busy');
    expect(report).toContain('Recent messages (0)');
    expect(report).not.toContain('457863c82b1e6d4f');
  });
  test('lists recent messages, redacted, and keeps the newest 30', () => {
    for (let i = 0; i < 35; ++i) recordProblem('notice', `message ${i} from /Users/dave/x`);
    const report = diagnosticReport(null, view);
    expect(recentProblems()).toHaveLength(30);
    expect(report).toContain('Recent messages (30)');
    expect(report).not.toContain('message 4 from');
    expect(report).toContain('notice: message 34 from /Users/…/x');
    expect(report).not.toContain('dave');
    expect(report).toContain('System: browser demo');
  });
});

describe('main-process diagnostics', () => {
  test('collects versions and every bundled program, without host or user names', () => {
    const collected = collectDiagnostics({ version: '0.1.0-preview.3', packaged: false });
    expect(Object.keys(collected.workers)).toEqual(WORKERS);
    expect(collected.node).toBe(process.versions.node);
    const text = JSON.stringify(collected);
    const os = require('node:os');
    expect(text).not.toContain(os.hostname());
    expect(text).not.toContain(os.userInfo().username);
  });
  test('fills in the bug-report form and bounds its length', () => {
    const url = new URL(issueUrl('v1', 'x'.repeat(10000)));
    expect(url.origin + url.pathname).toBe('https://github.com/mikro-design/airwolf/issues/new');
    expect(url.searchParams.get('template')).toBe('bug_report.yml');
    expect(url.searchParams.get('build')).toBe('v1');
    expect(url.searchParams.get('logs')).toHaveLength(6000);
  });
});
