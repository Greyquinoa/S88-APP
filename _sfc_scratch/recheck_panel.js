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

  // END chain
  await page.getByRole('button', { name: 'END', exact: true }).click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }

  // capture viewport transform before click
  const getTransform = async () => page.evaluate(() => {
    const vp = document.querySelector('.react-flow__viewport');
    return vp ? vp.style.transform : null;
  });

  const beforeClick = await getTransform();
  console.log('Transform before click:', beforeClick);

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '30_END_before_click.png'), fullPage: true });

  console.log('Clicking S25005 step...');
  await page.locator('text=S25005').first().click();
  await page.waitForTimeout(1000);

  const afterClick1 = await getTransform();
  console.log('Transform after click 1 (S25005):', afterClick1);
  console.log('Transform stable after click 1:', beforeClick === afterClick1);

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '31_END_S25005_panel.png'), fullPage: true });

  // click a transition
  console.log('Clicking T25005 transition...');
  await page.locator('text=T25005').first().click();
  await page.waitForTimeout(800);
  const afterClick2 = await getTransform();
  console.log('Transform after click 2 (T25005):', afterClick2);
  console.log('Transform stable after click 2:', afterClick1 === afterClick2);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '32_END_T25005_panel.png'), fullPage: true });

  // click another step
  console.log('Clicking S25035 step...');
  await page.locator('text=S25035').first().click();
  await page.waitForTimeout(800);
  const afterClick3 = await getTransform();
  console.log('Transform after click 3 (S25035):', afterClick3);
  console.log('Transform stable after click 3:', afterClick2 === afterClick3);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '33_END_S25035_panel.png'), fullPage: true });

  console.log('Errors so far:', JSON.stringify(errs));

  // --- Chain tab switching still works ---
  console.log('Switching to AGIT_F chain...');
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).first().click();
  await page.waitForTimeout(1500);
  const fitViewBtn2 = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn2.count()) { await fitViewBtn2.click(); await page.waitForTimeout(500); }
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '34_AGIT_F_after_tab_switch.png'), fullPage: true });
  const bodyHasStart = await page.locator('text=START').count();
  console.log('AGIT_F START node present after tab switch:', bodyHasStart > 0);

  // --- Jump navigation still works ---
  console.log('Clicking jump target label...');
  const jumpLabel = page.locator('div', { hasText: /AGIT_F\s*›\s*S01010/ }).last();
  await jumpLabel.click();
  await page.waitForTimeout(1000);
  const fitViewBtn3 = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn3.count()) { await fitViewBtn3.click(); await page.waitForTimeout(500); }
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '35_AGIT_F_after_jump_click.png'), fullPage: true });

  console.log('Final errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
