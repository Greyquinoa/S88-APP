const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1400 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => { consoleErrors.push('PAGEERROR: ' + err.message); });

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

  // END chain
  await page.getByRole('button', { name: 'END', exact: true }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '19_END_v2.png'), fullPage: true });
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '20_END_v2_bar_crop.png'), clip: { x: 480, y: 380, width: 1250, height: 220 } });

  // AGIT_F chain
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).first().click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '21_AGIT_F_v2.png'), fullPage: true });

  console.log('Console/page errors:', JSON.stringify(consoleErrors));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
