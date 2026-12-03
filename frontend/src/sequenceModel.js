// sequenceModel.js — UI-independent model + playback logic for the Sequence view.
//
// IEMT_SEQ stores steps per valve (RCMyy = valve yy, value = its step). The view
// needs the inverse — an ordered list of step groups per mode — plus the
// bookkeeping to animate it. Everything here is pure (no React, no DOM) so it
// can be unit tested: src/__tests__/sequenceModel.test.js.
import {
  parseStep, validateSequence, hasSequenceData, rcmName, slotName,
} from "./valveSequence.js";

export { hasSequenceData };

// ── Naming ───────────────────────────────────────────────────────────────────
// Plant tag of a valve = its matrix column name; RCMyy when the column has none.
// Bare valve numbers are never used as labels.
export function valveTag(columns, idx) {
  const name = (columns?.[idx] || "").trim();
  return name || rcmName(idx);
}

// ── Inversion: per-valve steps → ordered step groups ───────────────────────
// Returns { groups, notInSequence, invalid }.
//   groups[pos] = { step, pos, parallel, valves: [{ index, tag, rcm, step }] }
//   Sorted by step; valves sharing a step share a group (they open together).
//   Step 0 / blank valves go to notInSequence; unparseable or negative ones to invalid.
export function invertSteps(columns = [], steps = {}) {
  const buckets = new Map();
  const notInSequence = [];
  const invalid = [];
  columns.forEach((col, index) => {
    const v = { index, tag: valveTag(columns, index), rcm: rcmName(index) };
    const raw = steps?.[col];
    const p = parseStep(raw);
    if (!p.ok || p.value < 0) { invalid.push({ ...v, raw }); return; }
    if (p.value === 0) { notInSequence.push(v); return; }
    if (!buckets.has(p.value)) buckets.set(p.value, []);
    buckets.get(p.value).push({ ...v, step: p.value });
  });
  const groups = [...buckets.keys()].sort((a, b) => a - b).map((step, pos) => {
    const valves = buckets.get(step);
    return { step, pos, parallel: valves.length > 1, valves };
  });
  return { groups, notInSequence, invalid };
}

const joinAnd = tags => tags.length <= 1 ? (tags[0] || "")
  : `${tags.slice(0, -1).join(", ")} and ${tags[tags.length - 1]}`;

// "Mode 4: XV-101 opens first, then XV-102 and XV-103 together."
export function sequenceSentence(modeNr, groups) {
  if (!groups?.length) return `Mode ${modeNr}: no valves are sequenced.`;
  const last = groups.length - 1;
  const part = (g, i) => {
    const names = joinAnd(g.valves.map(v => v.tag));
    if (i === 0) return g.parallel ? `${names} open together first` : `${names} opens first`;
    const lead = i === last && groups.length > 2 ? "finally " : "then ";
    return lead + (g.parallel ? `${names} together` : names);
  };
  return `Mode ${modeNr}: ${groups.map(part).join(", ")}.`;
}

const worst = issues => issues.some(i => i.level === "error") ? "error"
  : issues.some(i => i.level === "warning") ? "warning" : null;

// ── Whole-view model ─────────────────────────────────────────────────────────
// modes: [{ mode_nr | iModeNr, mode_name, steps, slot? }]. A mode is labelled by
// its real mode number (iModeNr), never by the slot it is stored in.
// Returns { modes:[…], issues, globalIssues, maxGroups, level }.
export function buildSequenceModel({ columns = [], modes = [], allowParallel = false, gapsAreErrors = false, limits = {} } = {}) {
  const normalised = modes.map(m => ({ ...m, mode_nr: m.iModeNr ?? m.mode_nr }));
  const validation = validateSequence({ columns, modes: normalised }, { allowParallel, gapsAreErrors }, limits || {});

  const out = normalised.map(m => {
    const nr = m.mode_nr;
    const { groups, notInSequence, invalid } = invertSteps(columns, m.steps);
    const issues = validation.byMode[nr] || [];
    const slot = m.slot || slotName(nr);

    // valve index → issues touching that valve (for per-card amber badges)
    const valveIssues = {};
    for (const iss of issues) for (const v of iss.valves || []) (valveIssues[v.index] ||= []).push(iss);

    return {
      key: nr,
      modeNr: nr,
      label: `Mode ${nr}`,
      name: (m.mode_name ?? "").trim(),
      slot,
      groups,
      notInSequence,
      invalid,
      issues,
      valveIssues,
      level: worst(issues),
      sentence: sequenceSentence(nr, groups),
      valveCount: groups.reduce((n, g) => n + g.valves.length, 0),
      parallel: groups.some(g => g.parallel),
      // "XV-101 · Mode04.RCM01 = 1" lines, in valve order
      fields: groups.flatMap(g => g.valves).sort((a, b) => a.index - b.index)
        .map(v => ({ index: v.index, tag: v.tag, step: v.step, field: `${slot}.${v.rcm}` })),
    };
  });

  return {
    modes: out,
    issues: validation.issues,
    globalIssues: validation.issues.filter(i => i.modeNr == null),
    maxGroups: out.reduce((mx, m) => Math.max(mx, m.groups.length), 0),
    level: worst(validation.issues),
  };
}

// ── Playback state machine ───────────────────────────────────────────────────
// `cur` is the step being opened: -1 = everything CLOSED, 0..n-1 = that step is
// OPENING (earlier steps OPEN), n = everything OPEN. n = number of step groups.
export const STEP_MS = 1150;   // time per step

export const clampCur = (cur, n) => Math.min(n, Math.max(-1, cur));
export const stepBy = (cur, n, delta) => clampCur(cur + delta, n);
// One playback tick: walk forward and stop at all-open (plays once, no loop).
export const advance = (cur, n) => Math.min(n, cur + 1);
export const isFinished = (cur, n) => cur >= n;
// Where playback starts on Play: from the beginning if the last run finished.
export const startCur = (cur, n) => isFinished(cur, n) ? -1 : cur;
// Overview rows loop together over the longest chain (+1 for the all-open frame).
export const nextLoop = (ot, maxGroups) => ot >= maxGroups ? -1 : ot + 1;

export const stepStatus = (i, cur) => i < cur ? "done" : i === cur ? "act" : "idle";
export const STATUS_LABEL = { idle: "CLOSED", act: "OPENING…", done: "OPEN" };

// Number key → the mode with that real mode number (null when there is none).
export function modeForDigit(key, modes) {
  if (!/^[0-9]$/.test(key)) return null;
  return modes.find(m => m.modeNr === Number(key)) || null;
}
