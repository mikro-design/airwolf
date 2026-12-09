// Quitting the real Electron app: a quit request ends the process, and a
// receiver that is running releases the device first.
//
// SIGTERM (what Linux sends at logout or shutdown, and `kill` sends anywhere)
// once left the macOS app running with no window: before-quit deferred the
// quit to stop the receiver, Electron closed the window without quitting, and
// window-all-closed kept the app open as macOS apps do. Windows has no
// SIGTERM to send (Node terminates the process outright), so only the
// app.quit() cases run there.
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './window.mjs';

const workerName = `airwolf-follow-transport-tests${process.platform === 'win32' ? '.exe' : ''}`;
const worker = ['native/build', 'native/build/Release', 'native/build/bin']
  .map((directory) => path.resolve(directory, workerName))
  .find(existsSync);
assert.ok(worker, 'Build the native fake transport before running desktop tests');

async function quitCase({ receiving, how }) {
  const name = `${receiving ? 'receiving' : 'idle'}, ${how}`;
  const directory = mkdtempSync(path.join(tmpdir(), 'airwolf-quit-'));
  const marker = path.join(directory, 'device-open');
  const app = await electron.launch({
    args: [
      '.',
      `--user-data-dir=${path.join(directory, 'profile')}`,
      ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    ],
    env: {
      ...process.env,
      AIRWOLF_RADIO_PATH: worker,
      AIRWOLF_FAKE_STATE_FILE: marker,
      AIRWOLF_TEST_HEADLESS: '1',
      AIRWOLF_UPDATE_CHECK: '0',
    },
  });
  const child = app.process();
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  try {
    const page = await openWorkspace(app);
    if (receiving) {
      await page.evaluate(() => {
        globalThis.receivedSpectra = 0;
        window.radio.onSpectrum(() => globalThis.receivedSpectra++);
      });
      await page.getByLabel('Input source').selectOption('live');
      await page.getByRole('button', { name: 'BLE', exact: true }).click();
      await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
      await page.waitForFunction(() => globalThis.receivedSpectra >= 2);
      assert.equal(existsSync(marker), true, `${name}: the receiver did not open the device`);
    }
    const started = Date.now();
    if (how === 'SIGTERM') child.kill('SIGTERM');
    else void app.evaluate(({ app }) => app.quit()).catch(() => {});
    const result = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve(null), 10000)),
    ]);
    assert.ok(result, `${name}: Airwolf was still running 10 s after the quit request`);
    assert.equal(result.code, 0, `${name}: exit ${JSON.stringify(result)}`);
    assert.equal(existsSync(marker), false, `${name}: the receiver did not release the device`);
    console.log(`${name}: exited in ${Date.now() - started} ms`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const ways = process.platform === 'win32' ? ['app.quit()'] : ['SIGTERM', 'app.quit()'];
for (const how of ways) {
  await quitCase({ receiving: false, how });
  await quitCase({ receiving: true, how });
}
console.log(`Electron quit passed: ${ways.join(' and ')}, idle and while receiving.`);
