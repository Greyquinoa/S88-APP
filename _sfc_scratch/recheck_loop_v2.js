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

  await page.getByRole('button', { name: 'AGIT_F', exact: true }).click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '38_AGIT_F_v5_full.png'), fullPage: true });

  const loopStepBox = await page.locator('text=LoopStep').first().boundingBox();
  const loopStartBox = await page.locator('text=LoopStart').first().boundingBox();
  const t006Box = await page.locator('text=T006').first().boundingBox();
  const t007Box = await page.locator('text=T007').first().boundingBox();
  console.log('LoopStep:', JSON.stringify(loopStepBox));
  console.log('LoopStart:', JSON.stringify(loopStartBox));
  console.log('T006:', JSON.stringify(t006Box));
  console.log('T007:', JSON.stringify(t007Box));

  if (loopStepBox && t007Box) {
    const top = loopStepBox.y - 30;
    const bottom = t007Box.y + t007Box.height + 30;
    const left = Math.min(loopStepBox.x, loopStartBox.x) - 60;
    const right = Math.max(loopStepBox.x + loopStepBox.width, t006Box.x + t006Box.width) + 200;
    await page.screenshot({
      path: path.join(__dirname, 'screenshots', '39_loop_v5_crop.png'),
      clip: { x: Math.max(0, left), y: Math.max(0, top), width: right - left, height: bottom - top },
    });
  }

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
