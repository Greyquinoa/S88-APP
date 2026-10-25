const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1400 } });
  const page = await context.newPage();
  const errs = [];
  page.on('console', (msg) => { if (msg.type() === 'error') errs.push(msg.text()); });
  page.on('pageerror', (err) => { errs.push('PAGEERROR: ' + err.message); });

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
  await page.locator('div', { hasText: /^▼\s*Parameters$/ }).first().click();
  await page.waitForTimeout(800);

  const tabTexts = await page.$$eval('div', divs => {
    for (const d of divs) {
      const btns = Array.from(d.children).filter(c => c.tagName === 'BUTTON');
      if (btns.length >= 5) return btns.map(b => b.textContent);
    }
    return null;
  });
  console.log('Tabs:', JSON.stringify(tabTexts));

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '36_tabbar_after_fix.png'), clip: { x: 300, y: 150, width: 1300, height: 80 } });

  // Click AGIT_F and verify full chain renders
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '37_AGIT_F_after_dedup_fix.png'), fullPage: true });

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
