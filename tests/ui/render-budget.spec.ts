import { expect, test } from '@playwright/test';

// Live spectrum frames arrive about 15 times a second (native/src/main.cpp).
// Each must redraw the spectrum, not re-render the sidebar, packet list,
// status bar and inspector. Counts the components React renders per frame
// through the DevTools hook (development build, so names are kept).
test('a live spectrum frame re-renders the spectrum, not the whole window', async ({ page }) => {
  await page.addInitScript(() => {
    const counts = new Map<string, number>();
    const probe = { counting: false, counts, commits: 0 };
    (window as any).renderProbe = probe;
    let previous = new Set<any>();
    const name = (f: any) => f.type?.displayName ?? f.type?.name ?? f.type?.render?.name ?? '?';
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => {},
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      onCommitFiberRoot: (_id: number, root: any) => {
        // Walk every commit so the first counted one has a previous tree.
        const counting = probe.counting;
        if (counting) probe.commits += 1;
        // React marks a component it actually ran in this commit with the
        // PerformedWork flag (1); components it skipped keep it clear.
        const stack = [root.current];
        // A subtree React skipped keeps the same fiber objects (and their old
        // flags) as the previous commit; a rendered fiber is a new object.
        const seen = new Set<any>();
        while (stack.length) {
          const f = stack.pop();
          if (!f) continue;
          seen.add(f);
          if (counting && [0, 11, 14, 15].includes(f.tag) && f.flags & 1 && !previous.has(f)) {
            counts.set(name(f), (counts.get(name(f)) ?? 0) + 1);
          }
          if (f.sibling) stack.push(f.sibling);
          if (f.child) stack.push(f.child);
        }
        previous = seen;
      },
    };
    const capture = { spectrum: (_d: any) => {}, status: (_s: any) => {} };
    (window as any).capture = capture;
    (window as any).radio = {
      info: async () => ({ available: true, details: 'Test board' }),
      start: async () => capture.status({ state: 'streaming', message: 'Live' }),
      stop: async () => capture.status({ state: 'idle', message: 'Stopped' }),
      onPackets: () => () => {},
      onSpectrum: (fn: any) => {
        capture.spectrum = fn;
        return () => {};
      },
      onStatus: (fn: any) => {
        capture.status = fn;
        return () => {};
      },
    };
  });
  await page.goto('/');
  await page.getByLabel('Input source').selectOption('live');
  await page.getByRole('button', { name: 'Zigbee', exact: true }).click();
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop receiver', exact: true })).toBeVisible();
  await page.waitForTimeout(500);

  const FRAMES = 60;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const script = async () =>
    (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'ScriptDuration')!
      .value;
  const before = await script();
  await page.evaluate(async (FRAMES) => {
    const probe = (window as any).renderProbe;
    probe.counting = true;
    for (let n = 0; n < FRAMES; n++) {
      (window as any).capture.spectrum({
        frequencyHz: 2425e6,
        centerFrequencyHz: 2427e6,
        sampleRateHz: 8e6,
        bins: Array.from({ length: 2048 }, (_, k) => -100 + ((k * 7 + n * 13) % 23)),
        time: n / 15,
        samples: 533333,
        firstSample: n * 533333,
        endSample: (n + 1) * 533333,
        queueDroppedSamples: 0,
        displaySkipped: 0,
        packetQueueDrops: 0,
        decoder: 'zigbee',
        decodedFrames: 0,
        syncCandidates: 0,
        crcFailures: 0,
      });
      await new Promise((r) => setTimeout(r, 1000 / 15));
    }
    probe.counting = false;
  }, FRAMES);
  const scriptSeconds = (await script()) - before;
  const { counts, commits } = await page.evaluate(() => {
    const p = (window as any).renderProbe;
    return { counts: Object.fromEntries(p.counts), commits: p.commits };
  });
  const total = Object.values(counts as Record<string, number>).reduce((a, b) => a + b, 0);
  const top = Object.entries(counts as Record<string, number>)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25);
  console.log(
    `RENDER-BUDGET frames=${FRAMES} commits=${commits} renders=${total} perFrame=${(total / FRAMES).toFixed(1)} script=${scriptSeconds.toFixed(3)}s`,
  );
  console.log(`RENDER-BUDGET top ${JSON.stringify(top)}`);
  // Before the spectrum store, every frame re-rendered about 87 components,
  // App and the whole sidebar included; with the store, the spectrum panel
  // and its toolbar icons still did (about 9). Now only the plot renders per
  // frame, once; the rest (about 1.5 per frame here) are one-off renders
  // when reception starts. App renders only when a shown value changes.
  expect(counts.SpectrumPlot).toBe(FRAMES);
  expect(counts.Spectrum ?? 0).toBeLessThanOrEqual(2);
  expect(counts.SpectrumToolbar ?? 0).toBeLessThanOrEqual(2);
  expect(counts.App ?? 0).toBeLessThanOrEqual(2);
  expect(counts.PacketPanel ?? 0).toBeLessThanOrEqual(2);
  expect(counts.SidebarNav ?? 0).toBeLessThanOrEqual(2);
  expect(commits).toBeLessThanOrEqual(FRAMES + 2);
  expect(total / FRAMES).toBeLessThan(3);
});
