import { test, expect, type Page } from '@playwright/test';

// Readable text is at least 11 px; only all-capital labels (section titles,
// badges, counts) may be 10 px.
async function smallText(page: Page) {
  return page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent!.trim();
      const element = node.parentElement;
      if (!text || !element) continue;
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom < 0 || box.top > innerHeight) continue;
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden') continue;
      const size = parseFloat(style.fontSize);
      const capitals = style.textTransform === 'uppercase' || text === text.toUpperCase();
      if (size < 10 || (size < 11 && !capitals))
        found.push(
          `${size}px <${element.tagName.toLowerCase()} class="${element.className}"> ${text.slice(0, 40)}`,
        );
    }
    return [...new Set(found)];
  });
}

test('no readable text below 11 px in Live analysis, Discovery or IQ Capture', async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 982 });
  await page.goto('/');
  await page.getByLabel('Input source').selectOption('demo');
  await page.locator('tbody tr[data-packet-id]').nth(3).click();
  await expect(page.locator('.inspector')).toContainText('#0004');
  expect(await smallText(page)).toEqual([]);
  await page.getByRole('button', { name: 'Discovery', exact: true }).click();
  expect(await smallText(page)).toEqual([]);
  await page.getByRole('button', { name: 'IQ Capture', exact: true }).click();
  expect(await smallText(page)).toEqual([]);
});
