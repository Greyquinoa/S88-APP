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

  console.log('Navigating to app root...');
  await page.goto('http://localhost:5173', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);

  await page.screenshot({ path: path.join(SHOT_DIR, '01_home.png'), fullPage: true });
  console.log('Home screenshot taken.');

  const bodyText = await page.evaluate(() => document.body.innerText);
  console.log('---BODY TEXT SNIPPET---');
  console.log(bodyText.slice(0, 3000));

  console.log('---CONSOLE ERRORS SO FAR---', JSON.stringify(consoleErrors));
  console.log('---PAGE ERRORS SO FAR---', JSON.stringify(pageErrors));

  await browser.close();
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
