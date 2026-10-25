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

  // AGIT_F chain
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).first().click();
  await page.waitForTimeout(1500);
  let fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '25_AGIT_F_v4_full.png'), fullPage: true });

  // crop loop area
  const loopStepBox = await page.locator('text=LoopStep').first().boundingBox();
  const t006Box = await page.locator('text=T006').first().boundingBox();
  if (loopStepBox && t006Box) {
    const top = Math.min(loopStepBox.y, t006Box.y) - 40;
    const bottom = Math.max(loopStepBox.y + loopStepBox.height, t006Box.y + t006Box.height) + 40;
    await page.screenshot({
      path: path.join(__dirname, 'screenshots', '26_loop_v4_crop.png'),
      clip: { x: Math.max(0, loopStepBox.x - 60), y: top, width: 350, height: bottom - top },
    });
  }

  // crop jump area
  const jumpStepBox = await page.locator('text=JUMPStep').first().boundingBox();
  if (jumpStepBox) {
    await page.screenshot({
      path: path.join(__dirname, 'screenshots', '27_jump_v4_crop.png'),
      clip: { x: Math.max(0, jumpStepBox.x - 60), y: Math.max(0, jumpStepBox.y - 40), width: 500, height: 260 },
    });
  }

  // crop the linear-steps and double-bar area (top of chain) to check for diagonals
  const startBox = await page.locator('text=START').first().boundingBox();
  const s006Box = await page.locator('text=S006').first().boundingBox();
  if (startBox && s006Box) {
    await page.screenshot({
      path: path.join(__dirname, 'screenshots', '28_AGIT_F_v4_top_crop.png'),
      clip: { x: Math.max(0, startBox.x - 150), y: Math.max(0, startBox.y - 20), width: 500, height: (s006Box.y + s006Box.height) - startBox.y + 60 },
    });
  }

  // END chain
  await page.getByRole('button', { name: 'END', exact: true }).click();
  await page.waitForTimeout(1500);
  fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '29_END_v4_full.png'), fullPage: true });

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
