// "Report a problem": a plain-text summary the person reads, copies and
// chooses to share. Nothing is sent by the app. It holds versions, the
// receiver settings and recent messages; never packet bytes, keys, device
// serial numbers, network addresses or home-folder paths.

export interface MainDiagnostics {
  version: string;
  packaged: boolean;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  release: string;
  arch: string;
  cpu: string;
  memoryGb: number;
  /** Bundled native programs and whether each was found. */
  workers: Record<string, boolean>;
}

export interface WindowDiagnostics {
  build: string;
  workspace: string;
  source: string;
  backend: string;
  protocol: string;
  frequencyMHz: number;
  sampleRateMSps: number;
  receiver: { state: string; message: string };
  frames: number;
  /** The window's size in CSS pixels, which zoom changes. */
  viewport: string;
}

interface Entry {
  at: string;
  source: string;
  message: string;
}
const MAX_ENTRIES = 30;
const entries: Entry[] = [];

/** Keep a message for the report: notices, receiver errors, uncaught errors. */
export function recordProblem(source: string, message: string) {
  if (!message) return;
  entries.push({ at: new Date().toISOString(), source, message: message.slice(0, 500) });
  if (entries.length > MAX_ENTRIES) entries.shift();
}
export function recentProblems(): readonly Entry[] {
  return entries;
}

let watching = false;
/** Uncaught errors in the window go to the report as well. */
export function watchWindowErrors() {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('error', (event) => recordProblem('window', event.message));
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as unknown;
    recordProblem('window', reason instanceof Error ? reason.message : String(reason));
  });
}

/**
 * Removes what identifies a person or a device from free text: home folders,
 * network and MAC addresses, USB URIs and long hexadecimal runs (serial
 * numbers, keys, payload bytes).
 */
export function redact(text: string): string {
  return text
    .replace(/(\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^/\\\s'"]+/g, '$1…')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '[address]')
    .replace(/\b(?:ip|usb):[^\s,;)]+/gi, '[uri]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[address]')
    .replace(/\b(?:0x)?[0-9a-f]{8,}\b/gi, '[hex]');
}

export function diagnosticReport(
  main: MainDiagnostics | null,
  view: WindowDiagnostics,
  problems: readonly Entry[] = recentProblems(),
): string {
  const lines = [
    '### Airwolf diagnostics',
    '',
    `- Build: ${view.build}${main ? ` (version ${main.version}, ${main.packaged ? 'installed' : 'development'})` : ''}`,
  ];
  if (main) {
    lines.push(
      `- System: ${main.platform} ${main.release} ${main.arch}, ${main.cpu}, ${main.memoryGb} GB`,
      `- Runtime: Electron ${main.electron}, Chromium ${main.chrome}, Node ${main.node}`,
    );
    const missing = Object.entries(main.workers)
      .filter(([, found]) => !found)
      .map(([name]) => name);
    lines.push(
      `- Native programs: ${Object.keys(main.workers).length} bundled${missing.length ? `, missing: ${missing.join(', ')}` : ', all found'}`,
    );
  } else lines.push('- System: browser demo (no desktop bridge)');
  lines.push(
    `- View: ${view.workspace}, source ${view.source}, ${view.frames} frames, window ${view.viewport}`,
    `- Receiver: ${view.backend}, ${view.protocol}, ${view.frequencyMHz} MHz, ${view.sampleRateMSps} MS/s`,
    `- Receiver state: ${view.receiver.state}${view.receiver.message ? `: ${redact(view.receiver.message)}` : ''}`,
    '',
    `#### Recent messages (${problems.length})`,
    '',
  );
  if (!problems.length) lines.push('None.');
  for (const entry of problems)
    lines.push(`- ${entry.at.slice(11, 19)} ${entry.source}: ${redact(entry.message)}`);
  return lines.join('\n');
}
