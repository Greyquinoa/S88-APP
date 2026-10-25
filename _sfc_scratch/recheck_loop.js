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

  const loopStepBox = await page.locator('text=LoopStep').first().boundingBox();
  const t006Box = await page.locator('text=T006').first().boundingBox();
  console.log('LoopStep box:', JSON.stringify(loopStepBox));
  console.log('T006 box:', JSON.stringify(t006Box));

  if (loopStepBox && t006Box) {
    const top = Math.min(loopStepBox.y, t006Box.y) - 40;
    const bottom = Math.max(loopStepBox.y + loopStepBox.height, t006Box.y + t006Box.height) + 40;
    await page.screenshot({
      path: path.join(__dirname, 'screenshots', '24_loop_crop.png'),
      clip: { x: Math.max(0, loopStepBox.x - 60), y: top, width: 350, height: bottom - top },
    });
  }

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
