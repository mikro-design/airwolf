// The application menu in the real Electron app: Airwolf's own items instead of
// Electron's defaults, menu items reach the window, and a shortcut shown in the
// menu runs once even where the menu also sees the key (macOS).
import { _electron as electron } from 'playwright';
import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './window.mjs';

const directory = mkdtempSync(path.join(tmpdir(), 'airwolf-menu-'));
const app = await electron.launch({
  args: [
    '.',
    `--user-data-dir=${path.join(directory, 'profile')}`,
    ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
  ],
  env: { ...process.env, AIRWOLF_TEST_HEADLESS: '1' },
});
try {
  const page = await openWorkspace(app);
  const menu = await app.evaluate(({ Menu }) => {
    const walk = (items) =>
      items.flatMap((item) => [
        { id: item.id, label: item.label, role: item.role, accelerator: item.accelerator },
        ...(item.submenu ? walk(item.submenu.items) : []),
      ]);
    return walk(Menu.getApplicationMenu().items);
  });
  const ids = menu.map((item) => item.id);
  for (const id of [
    'open-capture',
    'export-capture',
    'workspace-live',
    'workspace-discovery',
    'workspace-iq',
    'toggle-receiver',
    'settings',
    'help',
    'report-problem',
  ])
    assert.ok(ids.includes(id), `menu item ${id} missing`);
  const labels = menu.map((item) => item.label).join(' | ');
  assert.ok(!/electron/i.test(labels), `Electron's default menu items remain: ${labels}`);
  assert.equal(menu.find((item) => item.id === 'workspace-iq').accelerator, 'CmdOrCtrl+3');

  // A menu item runs in the window.
  const click = (id) =>
    app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
  await click('workspace-discovery');
  await expect(page.getByRole('button', { name: 'Discovery', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await click('workspace-live');
  await expect(page.getByRole('button', { name: 'Live analysis', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await click('settings');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Report a problem opens a summary in the window; nothing leaves the app.
  await click('report-problem');
  const report = page.getByRole('dialog', { name: 'Report a problem' });
  const summary = report.getByLabel('Diagnostic summary');
  await expect(summary).toHaveValue(/### Airwolf diagnostics/);
  await expect(summary).toHaveValue(/Native programs: 8 bundled/);
  await expect(summary).toHaveValue(/Runtime: Electron \d+/);
  await page.keyboard.press('Escape');
  await expect(report).toHaveCount(0);

  // The shortcut and the menu command it may also trigger start the demo once.
  await page.getByLabel('Input source').selectOption('demo');
  const run = page.getByRole('button', { name: 'Run demo', exact: true });
  await expect(run).toBeVisible();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
  await click('toggle-receiver').catch(() => {}); // As macOS would, right after the key.
  await expect(page.getByRole('button', { name: 'Pause demo', exact: true })).toBeVisible();
  await page.waitForTimeout(700);
  await expect(page.getByRole('button', { name: 'Pause demo', exact: true })).toBeVisible();
  // A menu command on its own, later, still runs.
  await click('toggle-receiver');
  await expect(run).toBeVisible();
  console.log('Application menu: Airwolf items, menu commands and single-run shortcuts verified');
} finally {
  await app.close();
  rmSync(directory, { recursive: true, force: true });
}
