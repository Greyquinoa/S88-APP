const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1400 } });
  const page = await context.newPage();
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
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).click();
  await page.waitForTimeout(1500);
  // zoom in using controls '+' several times centered near loop before cropping wider
  const zoomInBtn = page.locator('.react-flow__controls-zoomin');
  await zoomInBtn.click(); await page.waitForTimeout(200);
  await zoomInBtn.click(); await page.waitForTimeout(200);
  await zoomInBtn.click(); await page.waitForTimeout(300);
  // scroll to LoopStart area
  await page.locator('text=LoopStart').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '40_loop_v5_zoomed.png'), fullPage: true });
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
