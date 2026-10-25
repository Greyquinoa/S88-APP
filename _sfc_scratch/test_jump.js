const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const SHOT_DIR = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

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
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).first().click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  await fitViewBtn.click();
  await page.waitForTimeout(500);

  // Get S01010 node bounding box BEFORE click
  const s01010Before = page.locator('text=S01010').first();
  const boxBefore = await s01010Before.boundingBox();
  console.log('S01010 box before click:', JSON.stringify(boxBefore));

  // click jump label
  const jumpLabel = page.locator('div', { hasText: /AGIT_F\s*›\s*S01010/ }).last();
  await jumpLabel.click();
  await page.waitForTimeout(1000);
  await fitViewBtn.click();
  await page.waitForTimeout(500);

  const s01010After = page.locator('text=S01010').first();
  const boxAfter = await s01010After.boundingBox();
  console.log('S01010 box after click:', JSON.stringify(boxAfter));

  if (boxAfter) {
    const pad = 40;
    await page.screenshot({
      path: path.join(SHOT_DIR, '14_S01010_highlight_crop.png'),
      clip: {
        x: Math.max(0, boxAfter.x - pad),
        y: Math.max(0, boxAfter.y - pad),
        width: boxAfter.width + pad * 2,
        height: boxAfter.height + pad * 2,
      },
    });
    console.log('Cropped highlight screenshot taken.');
  }

  await page.screenshot({ path: path.join(SHOT_DIR, '15_full_after_jump.png'), fullPage: true });

  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
