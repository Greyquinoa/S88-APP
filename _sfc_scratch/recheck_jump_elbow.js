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

  await page.getByRole('button', { name: 'AGIT_F', exact: true }).first().click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '22_AGIT_F_v3_full.png'), fullPage: true });

  // locate JUMPStep to crop around it
  const jumpStepBox = await page.locator('text=JUMPStep').first().boundingBox();
  console.log('JUMPStep box:', JSON.stringify(jumpStepBox));

  if (jumpStepBox) {
    await page.screenshot({
      path: path.join(__dirname, 'screenshots', '23_jump_elbow_crop.png'),
      clip: { x: Math.max(0, jumpStepBox.x - 60), y: Math.max(0, jumpStepBox.y - 40), width: 500, height: 260 },
    });
  }

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
