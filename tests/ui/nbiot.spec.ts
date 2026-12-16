import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { decode } from '../../src/lib/decoder';
import { writePcap } from '../../src/lib/capture';
const require = createRequire(import.meta.url);
const { createDissector } = require('../../electron/dissector.cjs');

test('NB-IoT MIB-NB and SIB1-NB rows open in the RRC inspector', async ({ page }, info) => {
  const worker = createDissector();
  await page.exposeFunction('nativeNbiotInfo', () => worker.info());
  await page.exposeFunction('nativeNbiotDecode', (request: unknown) => worker.dissect(request));
  await page.exposeFunction('nativeNbiotStop', () => worker.stop());
  await page.addInitScript(() => {
    const w = window as any;
    window.dissector = {
      info: () => w.nativeNbiotInfo(),
      decode: (r) => w.nativeNbiotDecode(r),
      stop: () => w.nativeNbiotStop(),
    };
  });
  const frames = [
    decode([0x14, 0x46, 0xc0, 0, 0], 'nbiot', { id: 1, time: 1, nbiotChannel: 'bcch-bch' }),
    decode(
      [...Buffer.from('4340009222060430286e87d04b1390b412a1021e000000000000', 'hex')],
      'nbiot',
      { id: 2, time: 2, nbiotChannel: 'bcch-dl-sch' },
    ),
  ];
  try {
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({
      name: 'nbiot.pcap',
      mimeType: 'application/vnd.tcpdump.pcap',
      buffer: Buffer.from(writePcap(frames)),
    });
    const rows = page.locator('tbody tr[data-packet-id]');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('.protocol-chip')).toHaveText('NB-IoT');
    await expect(rows.first()).toContainText('MIB-NB · standalone · SIB1-NB ×8, 208 bits');
    await rows.first().click();
    await expect(page.locator('.field-row[title^="lte-rrc.schedulingInfoSIB1_r13"]')).toContainText(
      '8 NPDSCH repetitions',
    );
    await rows.nth(1).click();
    await expect(page.locator('.field-row[title^="lte-rrc.freqBandIndicator_r13"]')).toContainText(
      '20',
    );
    await expect(page.locator('.field-row[title^="lte-rrc.trackingAreaCode_r13"]')).toContainText(
      '536',
    );
    await expect(page.getByLabel('Selected frame integrity')).toHaveText('CRC not checked');
    await page.screenshot({ path: info.outputPath('nbiot-inspector.png') });
  } finally {
    worker.close();
  }
});

test('the NB-IoT profile tunes a carrier and explains its scope', async ({ page }, info) => {
  await page.goto('/');
  await page.locator('.profile-buttons button', { hasText: 'NB-IoT' }).click();
  await expect(page.getByText('Native NB-IoT anchor-carrier search')).toBeVisible();
  await expect(page.getByLabel('Center frequency MHz')).toHaveValue('806.000');
  await page.screenshot({ path: info.outputPath('nbiot-profile.png') });
});
