const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('http://localhost:5173/sfc-import', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);
  console.log('URL:', page.url());
  console.log(await page.evaluate(() => document.body.innerText).then(t => t.slice(0,1500)));
  await browser.close();
})();
