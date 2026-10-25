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

  console.log('Clicking T01010...');
  await page.locator('text=T01010').first().click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '56_T01010_condition.png'), fullPage: true });
  const panelText = await page.evaluate(() => {
    const panel = document.querySelector('[style*="position: fixed"], aside, .side-panel') || document.body;
    return panel.innerText.slice(-2000);
  });
  console.log('Panel text (tail):', panelText.slice(-1500));

  console.log('Errors so far:', JSON.stringify(errs));

  // END chain transitions
  await page.getByRole('button', { name: 'END', exact: true }).click();
  await page.waitForTimeout(1500);
  const fitViewBtn2 = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn2.count()) { await fitViewBtn2.click(); await page.waitForTimeout(500); }

  console.log('Clicking T25005...');
  await page.locator('text=T25005').first().click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '57_T25005_condition.png'), fullPage: true });

  console.log('Clicking T25020...');
  await page.locator('text=T25020').first().click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '58_T25020_condition.png'), fullPage: true });

  console.log('Clicking S25005 step (regression check)...');
  await page.locator('text=S25005').first().click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '59_S25005_action_regression.png'), fullPage: true });

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
