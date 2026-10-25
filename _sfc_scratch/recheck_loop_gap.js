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
  const zoomInBtn = page.locator('.react-flow__controls-zoomin');
  for (let i=0;i<6;i++) { await zoomInBtn.click(); await page.waitForTimeout(150); }
  await page.locator('text=LoopStart').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '41_loop_gap_check.png'), fullPage: true });

  // Also inspect the actual SVG edge paths for anything connecting to T006 as target
  const edgeInfo = await page.evaluate(() => {
    const paths = Array.from(document.querySelectorAll('.react-flow__edge-path'));
    return paths.map(p => p.getAttribute('d')).slice(0, 40);
  });
  console.log('Edge paths count:', edgeInfo.length);
  console.log(JSON.stringify(edgeInfo, null, 1));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
