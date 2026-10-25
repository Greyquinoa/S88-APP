const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const SHOT_DIR = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const consoleErrors = [];
const pageErrors = [];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1400 } });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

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

  // Collapse Parameters panel to give canvas more room
  console.log('Collapsing parameters panel...');
  await page.locator('div', { hasText: /^▼\s*Parameters$/ }).first().click();
  await page.waitForTimeout(800);

  // --- END chain ---
  console.log('Clicking END chain tab...');
  await page.getByRole('button', { name: 'END', exact: true }).click();
  await page.waitForTimeout(1500);

  // Try to fit view via React Flow controls (zoom to fit button) if present
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) {
    await fitViewBtn.click();
    await page.waitForTimeout(500);
  }

  await page.screenshot({ path: path.join(SHOT_DIR, '10_END_chain.png'), fullPage: true });
  console.log('END chain screenshot taken.');

  // --- AGIT_F chain ---
  console.log('Clicking AGIT_F chain tab...');
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).first().click();
  await page.waitForTimeout(1500);

  const fitViewBtn2 = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn2.count()) {
    await fitViewBtn2.click();
    await page.waitForTimeout(500);
  }

  await page.screenshot({ path: path.join(SHOT_DIR, '11_AGIT_F_chain_fitview.png'), fullPage: true });
  console.log('AGIT_F chain (fit-view) screenshot taken.');

  // Zoom out further using the '-' control a couple times to see more detail at once
  const zoomOutBtn = page.locator('.react-flow__controls-zoomout');
  if (await zoomOutBtn.count()) {
    await zoomOutBtn.click();
    await zoomOutBtn.click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOT_DIR, '11b_AGIT_F_chain_zoomed_out.png'), fullPage: true });
    console.log('AGIT_F chain zoomed-out screenshot taken.');
  }

  console.log('---CONSOLE ERRORS (mid)---', JSON.stringify(consoleErrors));
  console.log('---PAGE ERRORS (mid)---', JSON.stringify(pageErrors));

  // --- Click the jump target label box "AGIT_F › S01010" ---
  console.log('Looking for jump target label...');
  const jumpLabel = page.locator('div', { hasText: /AGIT_F\s*›\s*S01010/ }).last();
  const jumpCount = await jumpLabel.count();
  console.log('Jump label matches:', jumpCount);
  if (jumpCount) {
    await jumpLabel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, '12_before_jump_click.png'), fullPage: true });
    await jumpLabel.click();
    await page.waitForTimeout(1000);
    // fit view again to see the highlighted node
    const fitViewBtn3 = page.locator('.react-flow__controls-fitview');
    if (await fitViewBtn3.count()) {
      await fitViewBtn3.click();
      await page.waitForTimeout(500);
    }
    await page.screenshot({ path: path.join(SHOT_DIR, '13_after_jump_click_highlighted.png'), fullPage: true });
    console.log('Jump click + highlight screenshot taken.');
  } else {
    console.log('WARNING: jump target label not found!');
  }

  console.log('---CONSOLE ERRORS (final)---', JSON.stringify(consoleErrors));
  console.log('---PAGE ERRORS (final)---', JSON.stringify(pageErrors));

  await browser.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
