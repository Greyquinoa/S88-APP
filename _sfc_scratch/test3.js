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

  await page.goto('http://localhost:5173/sfc-import', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);

  console.log('Clicking on LIB_AGIT-1.XML row...');
  await page.getByText('LIB_AGIT-1.XML').click();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(SHOT_DIR, '04_after_click_file.png'), fullPage: true });

  const bodyText = await page.evaluate(() => document.body.innerText);
  console.log('---BODY TEXT SNIPPET---');
  console.log(bodyText.slice(0, 3000));
  console.log('URL:', page.url());

  console.log('---CONSOLE ERRORS---', JSON.stringify(consoleErrors));
  console.log('---PAGE ERRORS---', JSON.stringify(pageErrors));

  await browser.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
