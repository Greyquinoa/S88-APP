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

  await page.goto('http://localhost:5173', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1000);

  // Open the rIX project
  console.log('Clicking rIX project...');
  await page.getByText('rIX', { exact: true }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT_DIR, '02_project_open.png'), fullPage: true });

  const url1 = page.url();
  console.log('URL after opening project:', url1);

  // Navigate to SFC Import via sidebar
  console.log('Clicking SFC Import nav...');
  await page.getByText('SFC Import', { exact: true }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOT_DIR, '03_sfc_import_page.png'), fullPage: true });
  console.log('URL:', page.url());

  const bodyText = await page.evaluate(() => document.body.innerText);
  console.log('---BODY TEXT SNIPPET---');
  console.log(bodyText.slice(0, 2000));

  console.log('---CONSOLE ERRORS---', JSON.stringify(consoleErrors));
  console.log('---PAGE ERRORS---', JSON.stringify(pageErrors));

  await browser.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
