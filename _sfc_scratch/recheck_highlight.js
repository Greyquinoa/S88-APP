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

  await page.getByRole('button', { name: 'END', exact: true }).click();
  await page.waitForTimeout(1500);
  const fitViewBtn = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn.count()) { await fitViewBtn.click(); await page.waitForTimeout(500); }

  const getTransform = async () => page.evaluate(() => {
    const vp = document.querySelector('.react-flow__viewport');
    return vp ? vp.style.transform : null;
  });

  const beforeClick = await getTransform();
  console.log('Transform before click:', beforeClick);

  // helper to get computed border style of a node by its text
  const getNodeBorder = async (text) => page.evaluate((t) => {
    const els = Array.from(document.querySelectorAll('.react-flow__node'));
    const el = els.find(e => e.textContent.includes(t));
    if (!el) return null;
    const inner = el.querySelector('div') || el;
    const cs = getComputedStyle(inner);
    return { border: cs.border, boxShadow: cs.boxShadow };
  }, text);

  // 1. Click S25005 step
  console.log('Clicking S25005...');
  await page.locator('text=S25005').first().click();
  await page.waitForTimeout(600);
  console.log('S25005 style after click:', JSON.stringify(await getNodeBorder('S25005')));
  const afterClick1 = await getTransform();
  console.log('Transform stable after click 1:', beforeClick === afterClick1);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '52_highlight_S25005.png'), fullPage: true });

  // 2. Click T25005 transition
  console.log('Clicking T25005...');
  await page.locator('text=T25005').first().click();
  await page.waitForTimeout(600);
  console.log('T25005 style after click:', JSON.stringify(await getNodeBorder('T25005')));
  console.log('S25005 style after switching selection:', JSON.stringify(await getNodeBorder('S25005')));
  const afterClick2 = await getTransform();
  console.log('Transform stable after click 2:', afterClick1 === afterClick2);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '53_highlight_T25005.png'), fullPage: true });

  // 3. click S25010 (different node) -- confirm T25005 highlight goes away
  console.log('Clicking S25010...');
  await page.locator('text=S25010').first().click();
  await page.waitForTimeout(600);
  console.log('S25010 style after click:', JSON.stringify(await getNodeBorder('S25010')));
  console.log('T25005 style after switching selection:', JSON.stringify(await getNodeBorder('T25005')));
  const afterClick3 = await getTransform();
  console.log('Transform stable after click 3:', afterClick2 === afterClick3);

  // 4. close panel via X button
  console.log('Closing panel...');
  await page.locator('text=×').first().click().catch(async () => {
    await page.getByRole('button', { name: '×' }).click().catch(()=>{});
  });
  await page.waitForTimeout(600);
  console.log('S25010 style after closing panel:', JSON.stringify(await getNodeBorder('S25010')));
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '54_after_close_panel.png'), fullPage: true });

  // 5. chain tab switch + jump nav still refit
  await page.getByRole('button', { name: 'AGIT_F', exact: true }).click();
  await page.waitForTimeout(1500);
  const fitViewBtn2 = page.locator('.react-flow__controls-fitview');
  if (await fitViewBtn2.count()) { await fitViewBtn2.click(); await page.waitForTimeout(500); }
  const transformAfterTabSwitch = await getTransform();
  console.log('Transform after tab switch (should differ from END chain transform, new chain layout):', transformAfterTabSwitch);

  const jumpLabel = page.locator('div', { hasText: /AGIT_F\s*›\s*S01010/ }).last();
  await jumpLabel.click();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '55_after_jump_nav.png'), fullPage: true });

  console.log('Errors:', JSON.stringify(errs));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
