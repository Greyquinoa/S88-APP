import test from "node:test";
import assert from "node:assert/strict";
import {
  valveTag, invertSteps, sequenceSentence, buildSequenceModel,
  advance, isFinished, startCur, nextLoop, clampCur, stepBy, stepStatus, modeForDigit,
} from "../sequenceModel.js";

const COLS = ["XV-101", "XV-102", "XV-103", "XV-104"];
const steps = arr => Object.fromEntries(COLS.map((c, i) => [c, arr[i]]));
const tags = groups => groups.map(g => g.valves.map(v => v.tag));
const model = (modes, extra = {}) => buildSequenceModel({ columns: COLS, modes, ...extra });

// ── Inversion / grouping ─────────────────────────────────────────────────────
test("normal order: steps 1,2,4,3 → XV-101, XV-102, XV-104, XV-103", () => {
  const { groups } = invertSteps(COLS, steps([1, 2, 4, 3]));
  assert.deepEqual(tags(groups), [["XV-101"], ["XV-102"], ["XV-104"], ["XV-103"]]);
  assert.deepEqual(groups.map(g => g.step), [1, 2, 3, 4]);
  assert.deepEqual(groups.map(g => g.pos), [0, 1, 2, 3]);
});

test("valve with step 0 (or blank) is excluded from the chain and listed as not in sequence", () => {
  const r = invertSteps(COLS, { "XV-101": 1, "XV-102": 0, "XV-103": 2 });
  assert.deepEqual(tags(r.groups), [["XV-101"], ["XV-103"]]);
  assert.deepEqual(r.notInSequence.map(v => v.tag), ["XV-102", "XV-104"]);
});

test("parallel valves are grouped into one step", () => {
  const { groups } = invertSteps(COLS, steps([1, 2, 2, 3]));
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[1].valves.map(v => v.tag), ["XV-102", "XV-103"]);
  assert.equal(groups[1].parallel, true);
  assert.equal(groups[0].parallel, false);
});

test("invalid values are kept out of the chain and reported", () => {
  const r = invertSteps(COLS, steps([1, "x", -2, 0]));
  assert.equal(r.groups.length, 1);
  assert.deepEqual(r.invalid.map(v => v.tag), ["XV-102", "XV-103"]);
});

test("tag comes from the column name; RCMyy when there is none; never a bare number", () => {
  assert.equal(valveTag(["XV-101", ""], 0), "XV-101");
  assert.equal(valveTag(["XV-101", ""], 1), "RCM02");
  assert.equal(valveTag(["XV-101", "  "], 1), "RCM02");
  const { groups } = invertSteps(["", "XV-2"], { "": 1, "XV-2": 2 });
  assert.deepEqual(tags(groups), [["RCM01"], ["XV-2"]]);
  assert.ok(!tags(groups).flat().some(t => /^\d+$/.test(t)));
});

// ── Sentence ─────────────────────────────────────────────────────────────────
test("sentence: sequential, parallel, single, empty", () => {
  const s = steps([1, 2, 2, 0]);
  assert.equal(sequenceSentence(4, invertSteps(COLS, s).groups),
    "Mode 4: XV-101 opens first, then XV-102 and XV-103 together.");
  assert.equal(sequenceSentence(1, invertSteps(COLS, steps([1, 2, 4, 3])).groups),
    "Mode 1: XV-101 opens first, then XV-102, then XV-104, finally XV-103.");
  assert.equal(sequenceSentence(2, invertSteps(COLS, steps([0, 1, 0, 0])).groups), "Mode 2: XV-102 opens first.");
  assert.equal(sequenceSentence(3, invertSteps(COLS, steps([1, 1, 1, 0])).groups),
    "Mode 3: XV-101, XV-102 and XV-103 open together first.");
  assert.equal(sequenceSentence(5, []), "Mode 5: no valves are sequenced.");
});

// ── Consistency flags ────────────────────────────────────────────────────────
test("gap in the steps is flagged on the mode (warning)", () => {
  const m = model([{ mode_nr: 1, steps: steps([1, 2, 4, 0]) }]).modes[0];
  assert.deepEqual(m.issues.map(i => i.code), ["SEQ_GAP"]);
  assert.equal(m.level, "warning");
});

test("duplicate step is flagged on the mode and on both valves (error)", () => {
  const m = model([{ mode_nr: 2, steps: steps([1, 1, 0, 0]) }]).modes[0];
  assert.deepEqual(m.issues.map(i => i.code), ["SEQ_DUPLICATE"]);
  assert.equal(m.level, "error");
  assert.deepEqual(Object.keys(m.valveIssues).sort(), ["0", "1"]);
  assert.match(m.valveIssues[0][0].message, /step 1 is assigned to XV-101 and XV-102/);
});

test("duplicates are not flagged when parallel steps are allowed", () => {
  const m = model([{ mode_nr: 2, steps: steps([1, 1, 0, 0]) }], { allowParallel: true }).modes[0];
  assert.deepEqual(m.issues, []);
  assert.equal(m.level, null);
  assert.equal(m.parallel, true);
});

test("gaps become errors when configured", () => {
  const m = model([{ mode_nr: 1, steps: steps([1, 2, 4, 0]) }], { gapsAreErrors: true }).modes[0];
  assert.equal(m.level, "error");
});

test("clean mode has no issues; problems are per mode", () => {
  const r = model([
    { mode_nr: 1, steps: steps([1, 2, 3, 4]) },
    { mode_nr: 2, steps: steps([1, 1, 0, 0]) },
  ]);
  assert.equal(r.modes[0].level, null);
  assert.equal(r.modes[1].level, "error");
  assert.equal(r.level, "error");
});

test("modes beyond the block's slots are flagged via limits", () => {
  const r = model([{ mode_nr: 9, steps: steps([1, 0, 0, 0]) }], { limits: { maxModeSlots: 5 } });
  assert.equal(r.modes[0].issues[0].code, "SEQ_LIMIT_MODE");
});

// ── Slot vs mode number ──────────────────────────────────────────────────────
test("slot Mode01 holding iModeNr=4 is labelled 'Mode 4'", () => {
  const m = model([{ slot: "Mode01", iModeNr: 4, steps: steps([1, 2, 0, 0]) }]).modes[0];
  assert.equal(m.label, "Mode 4");
  assert.equal(m.modeNr, 4);
  assert.equal(m.sentence.startsWith("Mode 4:"), true);
  assert.equal(m.fields[0].field, "Mode01.RCM01");   // where the value actually lives
});

test("default slot name follows the mode number (as IEMT_MTX does)", () => {
  const m = model([{ mode_nr: 4, mode_name: " Fill ", steps: steps([1, 0, 0, 0]) }]).modes[0];
  assert.equal(m.slot, "Mode04");
  assert.equal(m.name, "Fill");
  assert.deepEqual(m.fields, [{ index: 0, tag: "XV-101", step: 1, field: "Mode04.RCM01" }]);
});

test("model summary: counts and longest chain", () => {
  const r = model([
    { mode_nr: 1, steps: steps([1, 2, 3, 4]) },
    { mode_nr: 2, steps: steps([1, 1, 0, 0]) },
  ]);
  assert.equal(r.maxGroups, 4);
  assert.equal(r.modes[1].valveCount, 2);
  assert.equal(r.modes[1].groups.length, 1);
});

// ── Playback state machine ───────────────────────────────────────────────────
test("playback walks forward once and stops at all-open (no loop)", () => {
  const n = 3;
  const seq = [];
  let cur = -1;
  for (let i = 0; i < 6; i++) { cur = advance(cur, n); seq.push(cur); }
  assert.deepEqual(seq, [0, 1, 2, 3, 3, 3]);
  assert.equal(isFinished(2, n), false);
  assert.equal(isFinished(3, n), true);
});

test("Play after a finished run restarts from the beginning; otherwise resumes", () => {
  assert.equal(startCur(3, 3), -1);
  assert.equal(startCur(1, 3), 1);
  assert.equal(startCur(-1, 3), -1);
});

test("overview loop covers every step of the longest chain", () => {
  let ot = -1; const seq = [];
  for (let i = 0; i < 6; i++) { ot = nextLoop(ot, 3); seq.push(ot); }
  assert.deepEqual(seq, [0, 1, 2, 3, -1, 0]);
});

test("status per step: earlier done, current acting, later idle", () => {
  assert.deepEqual([0, 1, 2].map(i => stepStatus(i, 1)), ["done", "act", "idle"]);
  assert.deepEqual([0, 1].map(i => stepStatus(i, -1)), ["idle", "idle"]);
  assert.deepEqual([0, 1].map(i => stepStatus(i, 2)), ["done", "done"]);
});

test("stepping is clamped to -1..n", () => {
  assert.equal(stepBy(-1, 3, -1), -1);
  assert.equal(stepBy(3, 3, 1), 3);
  assert.equal(stepBy(1, 3, 1), 2);
  assert.equal(clampCur(99, 3), 3);
});

test("number keys select the mode with that real mode number", () => {
  const modes = model([{ mode_nr: 1, steps: {} }, { mode_nr: 4, steps: {} }]).modes;
  assert.equal(modeForDigit("4", modes).modeNr, 4);
  assert.equal(modeForDigit("2", modes), null);
  assert.equal(modeForDigit("a", modes), null);
  assert.equal(modeForDigit("12", modes), null);
});
