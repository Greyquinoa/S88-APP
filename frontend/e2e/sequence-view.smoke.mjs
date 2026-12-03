// Smoke test for the Sequence view. Needs `vite` running on PORT (default 5199)
// and Microsoft Edge/Chrome installed.
//   node e2e/sequence-view.smoke.mjs
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const URL = `http://localhost:${process.env.PORT || 5199}/e2e/sequence-harness.html`;
const EXE = process.env.BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const browser = await chromium.launch({ executablePath: EXE, headless: true });
let passed = 0;
const ok = name => { passed++; console.log("  ✔", name); };

async function open(colorScheme = "light", reducedMotion = "no-preference") {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 }, colorScheme, reducedMotion });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(URL);
  await page.waitForSelector(".sqv");
  return { page, ctx, errors };
}

// ── Overview ─────────────────────────────────────────────────────────────────
{
  const { page, ctx, errors } = await open();
  const tabs = await page.locator(".sqv-tab").allInnerTexts();
  assert.deepEqual(tabs.map(t => t.trim()), ["All modes", "Mode 1", "Mode 2", "Mode 3", "Mode 4"]);
  ok("tabs: All modes + real mode numbers");

  const rows = await page.locator(".sqv-row").count();
  assert.equal(rows, 4);
  const chain1 = await page.locator(".sqv-row").nth(0).locator(".sqv-chip").allInnerTexts();
  assert.deepEqual(chain1, ["XV-101", "XV-103", "XV-102"]);   // steps 1,3,2 on valves 1,2,3 → 101, 103, 102
  ok("overview chain shows plant tags in step order (XV-101 → XV-103 → XV-102)");

  assert.equal(await page.locator(".sqv-row").nth(1).locator(".sqv-grp.par").count(), 1);
  ok("parallel valves share a dashed group");

  assert.equal(await page.locator(".sqv-row").nth(2).locator(".sqv-warnicon").count(), 1);
  assert.equal(await page.locator(".sqv-tab", { hasText: "Mode 3" }).locator(".sqv-warnicon").count(), 1);
  assert.equal(await page.locator(".sqv-tab", { hasText: "Mode 1" }).locator(".sqv-warnicon").count(), 0);
  ok("problem modes get a warning icon on the tab and the overview row (clean modes do not)");

  // loop animation: chip states change over time
  const classes = async () => page.locator(".sqv-row").nth(0).locator(".sqv-chip").evaluateAll(es => es.map(e => e.className));
  const seen = new Set();
  for (let i = 0; i < 6; i++) { seen.add((await classes()).join("|")); await page.waitForTimeout(500); }
  assert.ok(seen.size >= 3, `overview should animate, saw ${seen.size} distinct frames`);
  ok("overview rows animate in a loop");

  // hover highlights the valve across all modes
  await page.locator(".sqv-row").nth(0).locator(".sqv-chip", { hasText: "XV-102" }).hover();
  assert.equal(await page.locator(".sqv-chip.hl").count(), 4);
  ok("hover highlights the same valve in all modes");

  // click opens the mode
  await page.locator(".sqv-row").nth(1).click();
  await page.waitForSelector(".sqv-rail");
  assert.equal(await page.locator(".sqv-tab[aria-selected=true]").innerText(), "Mode 2");
  ok("clicking a row opens that mode");
  assert.deepEqual(errors, []);
  await ctx.close();
}

// ── Detail view ──────────────────────────────────────────────────────────────
{
  const { page, ctx, errors } = await open();
  await page.locator(".sqv-tab", { hasText: "Mode 1" }).click();
  await page.waitForSelector(".sqv-rail");

  assert.equal(await page.locator(".sqv-controls, .sqv-scrub, .sqv-bar, .sqv-ctl").count(), 0);
  ok("lean UI: no control strip, scrubber or progress bar");

  const cards = await page.locator(".sqv-vc b").allInnerTexts();
  assert.deepEqual(cards, ["XV-101", "XV-103", "XV-102"]);
  assert.deepEqual(await page.locator(".sqv-vc small").allInnerTexts(), ["RCM01", "RCM03", "RCM02"]);
  ok("cards: tag as main label, RCMyy below, in step order");
  assert.equal(await page.locator(".sqv-sum").innerText(), "Mode 1: XV-101 opens first, then XV-103, finally XV-102.");
  ok("plain-text sentence");

  // plays once on opening, then stays at all-open (no loop)
  const status = async () => page.locator(".sqv-vc em").allInnerTexts();
  await page.waitForTimeout(1150 * 5 + 500);
  assert.deepEqual(await status(), ["OPEN", "OPEN", "OPEN"]);
  await page.waitForTimeout(2500);
  assert.deepEqual(await status(), ["OPEN", "OPEN", "OPEN"]);
  ok("plays once and stays at all OPEN (does not loop)");

  // click a step to jump; Space replays from the start when finished
  await page.locator(".sqv-sl", { hasText: "STEP 03" }).click();
  assert.deepEqual(await status(), ["OPEN", "OPEN", "OPENING…"]);
  ok("clicking a step jumps to it");

  await page.locator(".sqv-stage").focus();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await status(), ["OPEN", "OPEN", "OPEN"]);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await status(), ["CLOSED", "CLOSED", "CLOSED"]);
  ok("arrow keys step forward/back");

  const rot = await page.locator(".sqv-vc.act .sqv-gate, .sqv-vc.done .sqv-gate").first().evaluate(e => getComputedStyle(e).transform).catch(() => "none");
  await page.keyboard.press("ArrowRight");
  const rot2 = await page.locator(".sqv-vc.act .sqv-gate").evaluate(e => getComputedStyle(e).transform);
  assert.notEqual(rot2, "none");
  ok("gate icon is rotated for the opening valve");

  await page.keyboard.press("Space");
  await page.waitForTimeout(1500);
  assert.notDeepEqual(await status(), ["OPENING…", "CLOSED", "CLOSED"]);
  await page.keyboard.press("Space");
  const frozen = await status();
  await page.waitForTimeout(1500);
  assert.deepEqual(await status(), frozen);
  ok("Space plays and pauses");

  await page.keyboard.press("Escape");
  await page.waitForSelector(".sqv-row");
  ok("Esc returns to the overview");

  await page.locator(".sqv-stage").focus();
  await page.keyboard.press("4");
  await page.waitForSelector(".sqv-rail");
  assert.equal(await page.locator(".sqv-tab[aria-selected=true]").innerText(), "Mode 4");
  ok("number key selects the mode with that number");

  await page.locator("#outside").focus();
  await page.keyboard.press("2");
  assert.equal(await page.locator(".sqv-tab[aria-selected=true]").innerText(), "Mode 4");
  ok("keys are scoped to the view");
  assert.deepEqual(errors, []);
  await ctx.close();
}

// ── Problems, Not in sequence, live update ──────────────────────────────────
{
  const { page, ctx } = await open();
  await page.locator(".sqv-tab", { hasText: "Mode 3" }).click();
  await page.waitForSelector(".sqv-rail");
  const badge = await page.locator(".sqv-badge").count();
  assert.ok(badge >= 2, "both valves sharing step 1 carry an amber badge");
  const issueText = await page.locator(".sqv-issue").allInnerTexts();
  assert.ok(issueText.some(t => /step 1 is assigned to XV-101 and XV-102/.test(t)));
  assert.ok(issueText.some(t => /Mode01\.RCM01|Mode03\.RCM01/.test(t)), "field reference shown");
  ok("duplicate: badges on valves + exact reason with field reference");
  assert.match(await page.locator(".sqv-note").first().innerText(), /Not in sequence: XV-104/);
  ok("valves without a step are listed under Not in sequence");

  await page.locator(".sqv-tab", { hasText: "Mode 4" }).click();
  await page.waitForSelector(".sqv-rail");
  assert.ok((await page.locator(".sqv-issue").allInnerTexts()).some(t => /gap — step 3 is missing/.test(t)));
  ok("gap is reported");

  // live update: fix mode 4 → warning icon disappears without reload
  await page.evaluate(() => (window).__setModes([
    { mode_nr: 4, mode_name: "Rinse", steps: { "XV-101": 1, "XV-102": 2, "XV-103": 3 } },
  ]));
  await page.waitForTimeout(200);
  assert.equal(await page.locator(".sqv-warnicon").count(), 0);
  ok("view updates live when the sequence changes");

  // removing all steps hides the view
  await page.evaluate(() => (window).__setModes([{ mode_nr: 4, steps: {} }]));
  await page.waitForTimeout(200);
  assert.equal(await page.locator(".sqv").count(), 0);
  ok("hidden when no sequence data exists");
  await ctx.close();
}

// ── Dark mode + reduced motion ───────────────────────────────────────────────
{
  const light = await open("light");
  const dark = await open("dark");
  const acc = async p => p.locator(".sqv").evaluate(e => getComputedStyle(e).getPropertyValue("--sqv-acc").trim());
  const a = await acc(light.page), b = await acc(dark.page);
  assert.notEqual(a, b);
  assert.equal(b.toLowerCase(), "#25f0cf");
  ok(`theme: accent follows the colour scheme (${a} → ${b})`);
  await dark.page.screenshot({ path: process.env.TEMP + "/sqv-overview-dark.png" });
  await dark.page.locator(".sqv-tab", { hasText: "Mode 2" }).click();
  await dark.page.waitForSelector(".sqv-rail");
  await dark.page.waitForTimeout(2200);
  await dark.page.screenshot({ path: process.env.TEMP + "/sqv-detail-dark.png" });
  await light.page.locator(".sqv-tab", { hasText: "Mode 1" }).click();
  await light.page.waitForSelector(".sqv-rail");
  await light.page.waitForTimeout(2200);
  await light.page.screenshot({ path: process.env.TEMP + "/sqv-detail-light.png" });
  await light.ctx.close(); await dark.ctx.close();

  const rm = await open("light", "reduce");
  const anim = await rm.page.locator(".sqv-dot").evaluate(e => getComputedStyle(e).animationName);
  assert.equal(anim, "none");
  const before = await rm.page.locator(".sqv-row").nth(0).locator(".sqv-chip").evaluateAll(es => es.map(e => e.className).join());
  await rm.page.waitForTimeout(2500);
  const after = await rm.page.locator(".sqv-row").nth(0).locator(".sqv-chip").evaluateAll(es => es.map(e => e.className).join());
  assert.equal(before, after);
  ok("reduced motion: CSS animation off and overview loop stopped");
  await rm.page.locator(".sqv-tab", { hasText: "Mode 1" }).click();
  await rm.page.waitForSelector(".sqv-rail");
  await rm.page.waitForTimeout(1500);
  assert.deepEqual(await rm.page.locator(".sqv-vc em").allInnerTexts(), ["CLOSED", "CLOSED", "CLOSED"]);
  ok("reduced motion: no autoplay on opening a mode");
  await rm.ctx.close();
}

// ── Visible keyboard focus ───────────────────────────────────────────────────
{
  const { page, ctx } = await open();
  await page.locator("#outside").focus();
  await page.keyboard.press("Tab");           // first tab
  const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return `${s.outlineStyle} ${s.outlineWidth}`; });
  assert.match(outline, /solid 2px/);
  ok("focused control shows a visible outline");
  await ctx.close();
}

await browser.close();
console.log(`\n${passed} checks passed`);
