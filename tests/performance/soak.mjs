// Memory soak: the desktop app runs a continuous source for a long time while
// the resident memory of every Airwolf process (main, renderer, GPU, native
// workers) is sampled each minute. A leak shows as steady growth after the
// first minutes; a bounded app levels off once the live frame history fills.
//
//   npm run build && node tests/performance/soak.mjs --minutes 60
//   node tests/performance/soak.mjs --minutes 120 --source live --protocol ble \
//     --output .local/soak.json            # with a HackRF attached
//
// The demo source exercises the window, packet list, inspector and spectrum
// paths without a radio; --source live adds the native receiver and USB.
import { _electron as electron } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../desktop/window.mjs';

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const minutes = Number(option('minutes', 60));
const source = option('source', 'demo');
const protocol = option('protocol', 'zigbee');
const output = option('output', '');
const interval = Number(option('interval', 60)) * 1000;

/** Resident memory (MiB) of a process and all its descendants. */
function treeRss(root) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => {
      const [pid, ppid, rss, ...name] = line.trim().split(/\s+/);
      return { pid: Number(pid), ppid: Number(ppid), rss: Number(rss), name: name.join(' ') };
    });
  const tree = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows)
      if (!tree.has(row.pid) && tree.has(row.ppid)) {
        tree.add(row.pid);
        grew = true;
      }
  }
  const parts = rows.filter((row) => tree.has(row.pid));
  return {
    total: parts.reduce((sum, row) => sum + row.rss, 0) / 1024,
    largest: parts
      .sort((a, b) => b.rss - a.rss)
      .slice(0, 4)
      .map((row) => `${path.basename(row.name)} ${(row.rss / 1024).toFixed(0)}`),
  };
}

const directory = mkdtempSync(path.join(tmpdir(), 'airwolf-soak-'));
const app = await electron.launch({
  args: [
    '.',
    `--user-data-dir=${path.join(directory, 'profile')}`,
    ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
  ],
  env: { ...process.env, AIRWOLF_TEST_HEADLESS: '1', AIRWOLF_UPDATE_CHECK: '0' },
});
const samples = [];
try {
  const page = await openWorkspace(app);
  await page.keyboard.press('Escape');
  if (source === 'demo') {
    await page.getByLabel('Input source').selectOption('demo');
    await page.getByRole('button', { name: protocol === 'ble' ? 'BLE' : 'Zigbee' }).click();
    await page.getByRole('button', { name: 'Run demo', exact: true }).click();
  } else {
    await page.getByRole('button', { name: protocol === 'ble' ? 'BLE' : 'Zigbee' }).click();
    await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  }
  const pid = app.process().pid;
  const started = Date.now();
  for (;;) {
    const elapsed = (Date.now() - started) / 60000;
    const rss = treeRss(pid);
    const heap = await page.evaluate(() =>
      'memory' in performance ? Math.round(performance.memory.usedJSHeapSize / 2 ** 20) : null,
    );
    const frames = await page
      .getByText(/^\d[\d,]* of \d[\d,]* frames/)
      .first()
      .textContent()
      .then((text) => (text ?? '').split(' | ')[0])
      .catch(() => '');
    samples.push({
      minute: Number(elapsed.toFixed(1)),
      rssMiB: Math.round(rss.total),
      heapMiB: heap,
      frames,
    });
    console.log(
      `${elapsed.toFixed(1).padStart(6)} min  RSS ${rss.total.toFixed(0).padStart(5)} MiB  heap ${String(heap).padStart(4)} MiB  ${frames}  [${rss.largest.join(', ')}]`,
    );
    if (elapsed >= minutes) break;
    await page.waitForTimeout(interval);
  }
} finally {
  await app.close();
  rmSync(directory, { recursive: true, force: true });
}
// Growth after warm-up: least-squares slope over the second half.
const half = samples.filter((s) => s.minute >= minutes / 2);
const slope = (key) => {
  const xs = half.map((s) => s.minute),
    ys = half.map((s) => s[key]);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length,
    my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const num = xs.reduce((sum, x, i) => sum + (x - mx) * (ys[i] - my), 0),
    den = xs.reduce((sum, x) => sum + (x - mx) ** 2, 0);
  return den ? (num / den) * 60 : 0;
};
const report = {
  source,
  protocol,
  minutes,
  rssStartMiB: samples[0]?.rssMiB,
  rssEndMiB: samples.at(-1)?.rssMiB,
  rssSlopeMiBPerHourSecondHalf: Number(slope('rssMiB').toFixed(1)),
  heapSlopeMiBPerHourSecondHalf: half.every((s) => s.heapMiB !== null)
    ? Number(slope('heapMiB').toFixed(1))
    : null,
  // macOS moves RSS by 10-20 MiB as it compresses and reclaims pages, so a
  // slope over a short run can mislead: a leak also raises each quarter's mean.
  rssQuarterMeansMiB: [0, 1, 2, 3].map((q) => {
    const part = samples.filter(
      (s) => s.minute >= (q * minutes) / 4 && (s.minute < ((q + 1) * minutes) / 4 || q === 3),
    );
    return part.length
      ? Math.round(part.reduce((sum, s) => sum + s.rssMiB, 0) / part.length)
      : null;
  }),
  samples,
};
console.log(JSON.stringify({ ...report, samples: undefined }, null, 2));
if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
