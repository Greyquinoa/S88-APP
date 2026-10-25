// Smoke test for cell range selection + clipboard. Needs `vite` running on
// PORT (default 5199) and Microsoft Edge/Chrome installed.
//   node e2e/range-clipboard.smoke.mjs
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const URL = `http://localhost:${process.env.PORT || 5199}/e2e/harness.html`;
const EXE = process.env.BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1500, height: 800 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(URL);
await page.waitForSelector(".ag-center-cols-container .ag-cell");

const cell = (row, col) => page.locator(`.ag-row[row-index="${row}"] .ag-cell[col-id="${col}"]`).first();
const text = async (row, col) => (await cell(row, col).innerText()).trim();
const rangeCount = () => page.locator(".ag-cell.ig-range").count();
const status = () => page.locator(".ig-statusbar").innerText();
let passed = 0;
const ok = (name) => { passed++; console.log("  ✔", name); };

// 1. drag-select 3 rows x 2 cols
const a = await cell(0, "instanceName").boundingBox();
const b = await cell(2, "samplingTime").boundingBox();
await page.mouse.move(a.x + 10, a.y + a.height / 2);
await page.mouse.down();
await page.mouse.move(b.x + 10, b.y + b.height / 2, { steps: 8 });
await page.mouse.up();
assert.equal(await rangeCount(), 6);
ok("drag selects a 3x2 range (6 cells highlighted)");

// edges
assert.equal(await page.locator(".ag-cell.ig-range-top").count(), 2);
assert.equal(await page.locator(".ag-cell.ig-range-left").count(), 3);
ok("outer border classes applied (2 top, 3 left)");

// 2. status bar aggregates
let st = await status();
assert.match(st, /6\s*cells selected/);
assert.match(st, /Sum\s*3,300/);
assert.match(st, /Min\s*1,000/);
assert.match(st, /Max\s*1,200/);
ok("status bar shows count/sum/min/max");

// 3. Shift+Arrow extends
await page.keyboard.press("Shift+ArrowDown");
assert.equal(await rangeCount(), 8);
ok("Shift+ArrowDown extends range to 4 rows");

// 4. shift-click extends from anchor
const c = await cell(5, "samplingTime").boundingBox();
await page.keyboard.down("Shift");
await page.mouse.click(c.x + 10, c.y + c.height / 2);
await page.keyboard.up("Shift");
assert.equal(await rangeCount(), 12);
ok("Shift+click extends to row 5 (6 rows x 2 cols)");

// 5. copy -> TSV
await page.keyboard.press("Control+c");
const clip = await page.evaluate(() => navigator.clipboard.readText());
const lines = clip.split("\n");
assert.equal(lines.length, 6);
assert.equal(lines[0], "INST_001\t1000");
assert.equal(lines[5], "INST_006\t1500");
ok("Ctrl+C puts 6x2 TSV on the clipboard");

// 6. collapse with plain arrow
await cell(0, "instanceName").click();
assert.equal(await rangeCount(), 1);
ok("plain click collapses to one cell");

// 7. paste validation: numbers ok, bad value skipped
const paste = (data) => page.evaluate((d) => {
  const dt = new DataTransfer(); dt.setData("text/plain", d);
  document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
}, data);
await cell(10, "samplingTime").click();
await paste("2500\n2600\nabc\n2800");
await page.waitForTimeout(150);
assert.equal(await text(10, "samplingTime"), "2500");
assert.equal(await text(11, "samplingTime"), "2600");
assert.equal(await text(12, "samplingTime"), "1200".replace("1200", String(1000 + 12 * 100)), "invalid 'abc' left row 12 untouched");
assert.equal(await text(13, "samplingTime"), "2800");
assert.match(await status(), /Paste: 3 cells changed.*1 invalid skipped/);
ok("paste applies 3 valid numbers, skips invalid 'abc'");

// 8. paste by label into select column; read-only column skipped
await cell(0, "profileId").click();
await paste("CM_TRANS\tignored");
await page.waitForTimeout(150);
assert.equal(await text(0, "profileId"), "CM_TRANS");
ok("paste maps display label back to stored id (Type)");

// 9. undo restores
await cell(10, "samplingTime").click();
await page.keyboard.press("Control+z");   // undoes the last op (type paste)
await page.waitForTimeout(150);
assert.equal(await text(0, "profileId"), "CM_VALVE");
await page.keyboard.press("Control+z");
await page.waitForTimeout(150);
assert.equal(await text(10, "samplingTime"), String(1000 + 10 * 100));
assert.equal(await text(13, "samplingTime"), String(1000 + 13 * 100));
ok("Ctrl+Z undoes both pastes in order");

// 10. fill down
const f1 = await cell(1, "samplingTime").boundingBox();
const f2 = await cell(4, "samplingTime").boundingBox();
await page.mouse.click(f1.x + 10, f1.y + f1.height / 2);
await page.keyboard.down("Shift");
await page.mouse.click(f2.x + 10, f2.y + f2.height / 2);
await page.keyboard.up("Shift");
await page.keyboard.press("Control+d");
await page.waitForTimeout(150);
for (const r of [1, 2, 3, 4]) assert.equal(await text(r, "samplingTime"), "1100");
ok("Ctrl+D fills the top value down the selection");

// 11. single value into multi-cell selection (Excel behaviour)
await paste("777");
await page.waitForTimeout(150);
for (const r of [1, 2, 3, 4]) assert.equal(await text(r, "samplingTime"), "777");
ok("single value pasted over a multi-cell selection fills it");

// 12. sort clears the range
await page.locator(".ag-header-cell[col-id='instanceName'] .ag-header-cell-label").click();
await page.waitForTimeout(150);
assert.equal(await rangeCount(), 0);
ok("sorting clears the range (row indexes changed)");

// 13. editing still works (double-click, type, Enter)
await cell(20, "instanceName").dblclick();
await page.keyboard.press("Control+a");
await page.keyboard.type("RENAMED_X");
await page.keyboard.press("Enter");
await page.waitForTimeout(150);
assert.ok((await page.locator(".ag-cell:has-text('RENAMED_X')").count()) >= 1);
ok("inline editing unaffected (Ctrl+A inside editor stays native)");

assert.deepEqual(errors, [], "no page errors: " + errors.join(" | "));
ok("no uncaught page errors");
console.log(`\n${passed} checks passed`);
await browser.close();
