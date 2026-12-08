import { test, expect } from '@playwright/test';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('Settings keeps the frame history, band plan and intro in step with the views that show them', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Input source').selectOption('demo');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();

  // Frame history: the same choice as the packet list footer.
  await dialog.getByLabel('Live frame history setting').selectOption('5000');
  await expect(page.getByLabel('Live frame history', { exact: true })).toHaveValue('5000');

  // Band plan: the same choice as Discovery's.
  await dialog.getByLabel('Band plan setting').selectOption('US');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Discovery', exact: true }).click();
  await expect(page.getByLabel('Band plan', { exact: true })).toHaveValue('US');
  await page.getByLabel('Band plan', { exact: true }).selectOption('EU');
  await page.keyboard.press(`${mod}+,`);
  await expect(dialog.getByLabel('Band plan setting')).toHaveValue('EU');

  // Intro off: the next launch opens straight into the workspace.
  await dialog.getByLabel('Play the intro at launch').uncheck();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await expect(page.getByLabel('Input source')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Welcome to Airwolf' })).toHaveCount(0);
  // Remembered across launches.
  await expect(page.getByLabel('Live frame history', { exact: true })).toHaveValue('5000');
});
