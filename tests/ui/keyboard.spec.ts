import { test, expect } from '@playwright/test';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('workspace shortcuts switch views and arrow keys move the packet selection', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Input source').selectOption('demo');
  const rows = page.locator('tbody tr[data-packet-id]');
  await expect(rows).toHaveCount(36);

  // ↑/↓ select the neighbouring packet once one is selected.
  await rows.nth(2).click();
  await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(3)).toHaveAttribute('aria-selected', 'true');
  await expect(rows.nth(3)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(rows.nth(0)).toHaveAttribute('aria-selected', 'true');

  // Walking down past the visible rows keeps the selection in view.
  for (let i = 0; i < 35; i++) await page.keyboard.press('ArrowDown');
  const last = rows.nth(35);
  await expect(last).toHaveAttribute('aria-selected', 'true');
  // At the end of the list a fractional list height can hide a fraction of a pixel.
  await expect(last).toBeInViewport({ ratio: 0.95 });
  // A row in the middle comes fully into view.
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp');
  await expect(rows.nth(15)).toHaveAttribute('aria-selected', 'true');
  await expect(rows.nth(15)).toBeInViewport({ ratio: 1 });

  const nav = (name: string) => page.getByRole('button', { name, exact: true });
  await page.keyboard.press(`${mod}+2`);
  await expect(nav('Discovery')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press(`${mod}+3`);
  await expect(nav('IQ Capture')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press(`${mod}+1`);
  await expect(nav('Live analysis')).toHaveAttribute('aria-current', 'page');

  // Ctrl/⌘ Enter runs the sidebar's primary action: here, the demo.
  await expect(page.getByRole('button', { name: 'Run demo', exact: true })).toBeVisible();
  await page.keyboard.press(`${mod}+Enter`);
  await expect(page.getByRole('button', { name: 'Pause demo', exact: true })).toBeVisible();
  await page.keyboard.press(`${mod}+Enter`);
  await expect(page.getByRole('button', { name: 'Run demo', exact: true })).toBeVisible();
});

test('without a HackRF the empty live view offers the demo', async ({ page }) => {
  await page.addInitScript(() => {
    window.radio = {
      info: async () => ({ available: false, details: 'No HackRF found', serials: [] }),
      start: async () => {},
      stop: async () => {},
      onPackets: () => () => {},
      onStatus: () => () => {},
      onSpectrum: () => () => {},
    } as any;
  });
  await page.goto('/');
  await expect(page.getByLabel('Input source')).toHaveValue('live');
  await page.getByRole('button', { name: 'No HackRF found · try the demo' }).click();
  await expect(page.getByLabel('Input source')).toHaveValue('demo');
  await expect(page.locator('tbody tr[data-packet-id]')).toHaveCount(36);
});
