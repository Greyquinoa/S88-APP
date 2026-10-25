const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1000);
  await page.getByText('rIX', { exact: true }).click();
  await page.waitForTimeout(1500);
  await page.getByText('SFC Import', { exact: true }).click();
  await page.waitForTimeout(1500);
  await page.locator('tr', { hasText: 'LIB_AGIT-1.XML' }).click();
  await page.waitForTimeout(1500);
  await page.locator('tbody tr td').nth(1).click();
  await page.waitForTimeout(2000);
  const tabTexts = await page.$$eval('div', divs => {
    // find the tab row: div with multiple button children
    for (const d of divs) {
      const btns = Array.from(d.children).filter(c => c.tagName === 'BUTTON');
      if (btns.length >= 5) return btns.map(b => b.textContent);
    }
    return null;
  });
  console.log('Tabs:', JSON.stringify(tabTexts));
  await browser.close();
})();
