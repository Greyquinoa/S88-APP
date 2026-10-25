const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const SHOT_DIR = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const consoleErrors = [];
const pageErrors = [];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1200 } });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1000);

  console.log('Opening rIX project...');
  await page.getByText('rIX', { exact: true }).click();
  await page.waitForTimeout(1500);
  console.log('URL after project open:', page.url());

  console.log('Clicking SFC Import nav...');
  await page.getByText('SFC Import', { exact: true }).click();
  await page.waitForTimeout(1500);
  console.log('URL:', page.url());
  await page.screenshot({ path: path.join(SHOT_DIR, '07_sfc_list.png'), fullPage: true });

  let bodyText = await page.evaluate(() => document.body.innerText);
  console.log('---LIST BODY---');
  console.log(bodyText.slice(0, 1500));

  console.log('Clicking table row to open picker...');
  await page.locator('tr', { hasText: 'LIB_AGIT-1.XML' }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT_DIR, '08_picker_view.png'), fullPage: true });

  bodyText = await page.evaluate(() => document.body.innerText);
  console.log('---PICKER BODY---');
  console.log(bodyText.slice(0, 2000));

  console.log('Opening phase detail (click name cell)...');
  await page.locator('tbody tr td').nth(1).click();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(SHOT_DIR, '09_phase_detail_initial.png'), fullPage: true });

  bodyText = await page.evaluate(() => document.body.innerText);
  console.log('---DETAIL BODY---');
  console.log(bodyText.slice(0, 2500));

  console.log('---CONSOLE ERRORS---', JSON.stringify(consoleErrors));
  console.log('---PAGE ERRORS---', JSON.stringify(pageErrors));

  await browser.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
