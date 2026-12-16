import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Native worker events from a generated inventory (tests/rfid.test.ts).
const events = readFileSync(new URL('../fixtures/rfid-events.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));

test('UHF RFID reader commands and tag replies are listed and inspected', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const state = { packets: (_: any) => {}, status: (_: any) => {}, configs: [] as any[] };
    (window as any).rfidTest = state;
    window.radio = {
      info: async () => ({ available: true, details: 'Test receiver' }),
      start: async (config) => {
        state.configs.push(config);
        state.status({ state: 'streaming', message: 'Live' });
      },
      stop: async () => state.status({ state: 'idle', message: 'Stopped' }),
      onPackets: (fn) => {
        state.packets = fn;
        return () => {};
      },
      onStatus: (fn) => {
        state.status = fn;
        return () => {};
      },
      onSpectrum: () => () => {},
    };
  });
  await page.goto('/');
  await page.locator('.profile-buttons button', { hasText: 'RFID' }).click();
  await expect(page.getByLabel('Center frequency MHz')).toHaveValue('866.300');
  await expect(page.getByText(/Tune to the reader’s carrier/)).toBeVisible();
  await page.getByRole('button', { name: 'Start receiver', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).rfidTest.configs.at(-1)?.decoder))
    .toBe('rfid');
  const shown = events.filter((e) => ['Query', 'ACK', 'EPC', 'RN16', 'Data'].includes(e.rfidKind));
  await page.evaluate(
    (packets) => (window as any).rfidTest.packets({ dropped: 0, packets }),
    shown,
  );
  const rows = page.locator('tbody tr[data-packet-id]');
  await expect(rows).toHaveCount(shown.length);
  await expect(rows.first().locator('.protocol-chip')).toHaveText('RFID');
  const epc = rows.filter({ hasText: 'EPC ' }).first();
  await expect(epc).toContainText('CRC correct');
  await epc.click();
  await expect(page.getByLabel('Selected frame integrity')).toHaveText('CRC correct');
  await expect(page.getByText(/Tag reply · (FM0|Miller-4) · BLF/)).toBeVisible();
  const query = rows.filter({ hasText: /Query · DR/ }).first();
  await query.click();
  await expect(page.getByText(/Reader command · Tari/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('rfid-inspector.png') });
  const rn16 = rows.filter({ hasText: 'RN16' }).first();
  await rn16.click();
  await expect(page.getByLabel('Selected frame integrity')).toHaveText('CRC not checked');
  expect(errors).toEqual([]);
});

test('a carrier outside 840–960 MHz turns RFID decoding off', async ({ page }) => {
  await page.goto('/');
  await page.locator('.profile-buttons button', { hasText: 'RFID' }).click();
  const frequency = page.getByLabel('Center frequency MHz');
  await frequency.fill('433.920');
  await frequency.press('Enter');
  await expect(page.getByText(/Select a reader carrier between 840 and 960 MHz/)).toBeVisible();
});
