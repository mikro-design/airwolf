// The new-version check in the real Electron app, against a local stand-in for
// GitHub's API (AIRWOLF_UPDATE_URL): the launch check shows a notice for a
// newer release, dismissing it is remembered across launches, a page outside
// the repository's releases cannot be opened, and turning the check off in
// Settings stops the launch request. Without AIRWOLF_UPDATE_URL a development
// build never checks at launch, so the other desktop tests make no request.
import { _electron as electron } from 'playwright';
import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './window.mjs';

const requests = [];
const server = createServer((request, response) => {
  requests.push(request.headers['user-agent']);
  response.setHeader('Content-Type', 'application/json');
  response.end(
    JSON.stringify({
      tag_name: 'v99.0.0',
      html_url: 'https://github.com/mikro-design/airwolf/releases/tag/v99.0.0',
    }),
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/releases/latest`;

const directory = mkdtempSync(path.join(tmpdir(), 'airwolf-updates-'));
const launch = (env = {}) =>
  electron.launch({
    args: [
      '.',
      `--user-data-dir=${path.join(directory, 'profile')}`,
      ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    ],
    env: { ...process.env, AIRWOLF_TEST_HEADLESS: '1', ...env },
  });

try {
  // A newer release is offered at launch.
  let app = await launch({ AIRWOLF_UPDATE_URL: url });
  let page = await openWorkspace(app);
  const notice = page.getByRole('status').filter({ hasText: 'is available' });
  await expect(notice).toContainText('Airwolf 99.0.0 is available');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /^Airwolf\/\d+\.\d+\.\d+/);
  // Only the repository's release pages open.
  const refused = await page.evaluate(() =>
    window.updates.open('https://example.com/').then(
      () => 'opened',
      (error) => error.message,
    ),
  );
  assert.match(refused, /Not an Airwolf release page/);
  // Dismissed until the next release, across launches.
  await page.getByRole('button', { name: 'Dismiss update notice' }).click();
  await expect(notice).toHaveCount(0);
  await app.close();

  app = await launch({ AIRWOLF_UPDATE_URL: url });
  page = await openWorkspace(app);
  await expect.poll(() => requests.length).toBe(2);
  await expect(page.getByRole('status').filter({ hasText: 'is available' })).toHaveCount(0);
  // Settings reports the result and turns the launch check off.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toContainText('99.0.0 is available.');
  await dialog.getByLabel('Check for new versions at launch').uncheck();
  await dialog.getByRole('button', { name: 'Check now' }).click();
  await expect.poll(() => requests.length).toBe(3);
  await app.close();

  app = await launch({ AIRWOLF_UPDATE_URL: url });
  page = await openWorkspace(app);
  await page.waitForTimeout(1500);
  assert.equal(requests.length, 3, 'the launch check ran although it was turned off');
  await app.close();

  // A development build without the stand-in never checks at launch.
  rmSync(path.join(directory, 'profile'), { recursive: true, force: true });
  app = await launch({ AIRWOLF_UPDATE_URL: '' });
  page = await openWorkspace(app);
  await page.waitForTimeout(1500);
  const state = await page.evaluate(() => window.updates.check(true));
  assert.equal(state, null);
  await app.close();
  console.log('Update check: notice, dismissal, release-page guard and Settings switch passed.');
} finally {
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
