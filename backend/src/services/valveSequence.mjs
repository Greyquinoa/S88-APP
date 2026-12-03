// valveSequence.mjs — pure valve-sequencing (IEMT_SEQ) logic.
//
// No DB, no DOM, no Node APIs: shared verbatim by the backend (validation +
// XML generation) and the frontend (editor validation + Sequence view).
// The frontend keeps a byte-identical copy at frontend/src/valveSequence.js —
// edit this file, then copy it over (valveSequence.test.js fails on drift).
//
// Data shape (mirrors the IEMT_MTX matrix composite):
//   columns: string[]                       valve/CM names; index i ↔ RCM(i+1)
//   modes:   [{ mode_nr, mode_name, steps: { [columnName]: step } }]
// A step is the valve's position in the opening order of that mode:
//   1 = opens first, N = opens last, 0 / missing = not in the sequence.

// IEMT_SEQ is written by the same writer as IEMT_MTX (xmlGenerator
// emitMatrixBlockLines): same ModeXX / iModeNr / RCMyy layout and datatypes —
// only the RCM values are opening steps instead of valve command codes.
export const SEQ_BLOCK = 'IEMT_SEQ';

// Slot / member naming — identical to the IEMT_MTX emitter (slot = mode number).
export const pad2      = n => String(n).padStart(2, '0');
export const slotName  = modeNr => `Mode${pad2(modeNr)}`;
export const rcmName   = idx => `RCM${pad2(idx + 1)}`;
export const fieldRef  = (modeNr, idx) => `${slotName(modeNr)}.${rcmName(idx)}`;

export function valveLabel(columns, idx) {
  const name = (columns?.[idx] || '').trim();
  return name || `Valve ${idx + 1}`;
}

// "Mode 4" / "Mode 4 – Fill". Always the real mode number (iModeNr), never the
// slot name, so the view reads the same whatever slot a mode lands in.
export function modeDisplayName(mode) {
  const nr = mode?.iModeNr ?? mode?.mode_nr;
  const name = (mode?.mode_name ?? mode?.modeName ?? '').trim();
  return name ? `Mode ${nr} – ${name}` : `Mode ${nr}`;
}

// '' / null / undefined → 0 (blank cell = not in sequence). Returns
// { ok:false } for anything that is not a whole number, so callers can report it.
export function parseStep(raw) {
  if (raw === '' || raw === null || raw === undefined) return { ok: true, value: 0 };
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '') return { ok: true, value: 0 };
  const n = typeof s === 'number' ? s : (/^[+-]?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return { ok: false, value: null };
  return { ok: true, value: n };
}

const stepOf = (mode, col) => parseStep(mode?.steps?.[col]);

export function hasSequenceData(modes) {
  return (modes || []).some(m => Object.values(m?.steps || {}).some(v => {
    const p = parseStep(v);
    return p.ok && p.value > 0;
  }));
}

// The feature is opt-in: no IEMT_SEQ output unless enabled AND some step is set.
export function isSequenceActive(flags, modes) {
  return !!flags?.seq_enabled && hasSequenceData(modes);
}

// Array limits from the library block definition (never hardcoded).
//   seqVars: top-level variable names of the IEMT_SEQ library block (may be empty)
//   mtxVars: same for IEMT_MTX — slots mirror IEMT_MTX, so its ModeXX count is
//            the fallback slot limit when IEMT_SEQ is not in the library yet.
// Returns null for a limit that the library does not define (check is skipped).
export function resolveSeqLimits({ seqVars = [], mtxVars = [] } = {}) {
  const maxOf = (names, re) => names.reduce((mx, n) => {
    const m = re.exec(n || '');
    return m ? Math.max(mx ?? 0, parseInt(m[1], 10)) : mx;
  }, null);
  const modeRe = /^Mode(\d+)$/;
  const rcmRe  = /^(?:Mode\d+\.)?RCM(\d+)$/;
  const seqModes = maxOf(seqVars, modeRe);
  const mtxModes = maxOf(mtxVars, modeRe);
  return {
    maxModeSlots: seqModes ?? mtxModes ?? null,
    maxValves:    maxOf(seqVars, rcmRe) ?? maxOf(mtxVars, rcmRe) ?? null,
    source:       seqModes != null ? SEQ_BLOCK : (mtxModes != null ? 'IEMT_MTX' : null),
  };
}

// ── Validation ───────────────────────────────────────────────────────────────
// opts:   { allowParallel = false, gapsAreErrors = false }
// limits: { maxModeSlots, maxValves } (null = unknown, check skipped)
// Returns { errors, warnings, issues, byMode } — every issue carries
// { level, code, modeNr, valves:[{index,name,field}], ref, message }.
export function validateSequence({ columns = [], modes = [] } = {}, opts = {}, limits = {}) {
  const issues = [];
  const add = (level, code, modeNr, valveIdxs, message) => {
    const valves = valveIdxs.map(i => ({ index: i, name: valveLabel(columns, i), field: modeNr != null ? fieldRef(modeNr, i) : rcmName(i) }));
    const ref = [modeNr != null ? `Mode ${modeNr}` : null, valves.map(v => `${v.name} (${v.field})`).join(', ') || null]
      .filter(Boolean).join(' / ');
    issues.push({ level, code, modeNr: modeNr ?? null, valves, ref, message });
  };
  const nValves = columns.length;

  if (limits.maxValves != null && nValves > limits.maxValves) {
    add('error', 'SEQ_LIMIT_VALVES', null, [],
      `${nValves} valves defined but ${SEQ_BLOCK} only has RCM01..${rcmName(limits.maxValves - 1)} — remove ${nValves - limits.maxValves} valve(s).`);
  }

  const seenNr = new Map();
  for (const mode of modes) {
    const nr = mode?.mode_nr;
    if (!Number.isInteger(nr) || nr < 1) {
      add('error', 'SEQ_MODE_NR', null, [], `Mode number "${nr}" is invalid — mode numbers must be whole numbers ≥ 1.`);
      continue;
    }
    if (seenNr.has(nr)) {
      add('error', 'SEQ_DUP_MODE', nr, [], `Mode ${nr}: mode number is used twice — both would write slot ${slotName(nr)}.`);
    }
    seenNr.set(nr, true);
    if (limits.maxModeSlots != null && nr > limits.maxModeSlots) {
      add('error', 'SEQ_LIMIT_MODE', nr, [],
        `Mode ${nr}: ${SEQ_BLOCK} has no slot ${slotName(nr)} (block defines Mode01..${slotName(limits.maxModeSlots)}).`);
    }

    const byStep = new Map();   // step → [valve idx]
    columns.forEach((col, i) => {
      const raw = mode?.steps?.[col];
      const p = parseStep(raw);
      if (!p.ok) {
        add('error', 'SEQ_NOT_INT', nr, [i], `Mode ${nr} / ${valveLabel(columns, i)}: step "${raw}" is not a whole number — use 0 (not in sequence) or 1..${nValves}.`);
        return;
      }
      if (p.value < 0 || p.value > nValves) {
        add('error', 'SEQ_RANGE', nr, [i], `Mode ${nr} / ${valveLabel(columns, i)}: step ${p.value} is out of range — allowed 0..${nValves} (number of valves).`);
        return;
      }
      if (p.value > 0) {
        if (!byStep.has(p.value)) byStep.set(p.value, []);
        byStep.get(p.value).push(i);
      }
    });

    if (!opts.allowParallel) {
      for (const [step, idxs] of byStep) {
        if (idxs.length < 2) continue;
        add('error', 'SEQ_DUPLICATE', nr, idxs,
          `Mode ${nr}: step ${step} is assigned to ${idxs.map(i => valveLabel(columns, i)).join(' and ')} — each step may hold one valve. Change one, or enable "Allow parallel steps" if they should open together.`);
      }
    }

    const used = [...byStep.keys()].sort((a, b) => a - b);
    if (used.length) {
      const missing = [];
      for (let s = 1; s < used[used.length - 1]; s++) if (!byStep.has(s)) missing.push(s);
      if (missing.length) {
        add(opts.gapsAreErrors ? 'error' : 'warning', 'SEQ_GAP', nr, [],
          `Mode ${nr}: sequence has a gap — step${missing.length > 1 ? 's' : ''} ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing (steps used: ${used.join(', ')}). Steps should run 1, 2, 3… without holes.`);
      }
    }
  }

  const byMode = {};
  for (const iss of issues) if (iss.modeNr != null) (byMode[iss.modeNr] ||= []).push(iss);
  return {
    issues,
    errors:   issues.filter(i => i.level === 'error'),
    warnings: issues.filter(i => i.level === 'warning'),
    byMode,
  };
}

// ── View logic: invert per-valve steps into the opening order ──────────────
// Returns { chain: [{ step, valves:[{index,name,rcm}] }], notInSequence, invalid }.
// Valves sharing a step land in the same chain entry (opening together).
export function orderSequence(columns = [], steps = {}) {
  const groups = new Map();
  const notInSequence = [];
  const invalid = [];
  columns.forEach((col, i) => {
    const v = { index: i, name: valveLabel(columns, i), rcm: rcmName(i) };
    const p = parseStep(steps?.[col]);
    if (!p.ok || p.value < 0) { invalid.push({ ...v, raw: steps?.[col] }); return; }
    if (p.value === 0) { notInSequence.push(v); return; }
    if (!groups.has(p.value)) groups.set(p.value, []);
    groups.get(p.value).push(v);
  });
  const chain = [...groups.keys()].sort((a, b) => a - b).map(step => ({ step, valves: groups.get(step) }));
  return { chain, notInSequence, invalid };
}

const joinAnd = names => names.length <= 1 ? (names[0] || '')
  : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

// "Mode 4: Valve 1 opens first, then Valve 2, then Valve 4, then Valve 3."
export function describeSequence(modeLabel, chain) {
  if (!chain?.length) return `${modeLabel}: no valves are sequenced.`;
  const part = (g, first) => {
    const names = g.valves.map(v => v.name);
    const verb = names.length > 1 ? 'open together' : 'opens';
    return first ? `${joinAnd(names)} ${verb} first` : `${joinAnd(names)}${names.length > 1 ? ' together' : ''}`;
  };
  if (chain.length === 1) {
    const names = chain[0].valves.map(v => v.name);
    return `${modeLabel}: ${joinAnd(names)} ${names.length > 1 ? 'open together' : 'opens'} (only step).`;
  }
  return `${modeLabel}: ${chain.map((g, i) => (i === 0 ? '' : 'then ') + part(g, i === 0)).join(', ')}.`;
}

// Compact chain for the All-modes overview: "1 → 2 → 4 → 3", parallel "(2+5)".
// Uses valve numbers (RCM index), which stay short regardless of tag names.
export function formatChainCompact(chain) {
  if (!chain?.length) return '—';
  return chain.map(g => g.valves.length > 1
    ? `(${g.valves.map(v => v.index + 1).join('+')})`
    : String(g.valves[0].index + 1)).join(' → ');
}

// Per-instance log line counts: modes with ≥1 step, valves with a step in ≥1 mode.
export function summarizeSequence({ columns = [], modes = [] } = {}) {
  let modesSequenced = 0, assignments = 0;
  const valves = new Set();
  for (const mode of modes) {
    let any = false;
    columns.forEach(col => {
      const p = stepOf(mode, col);
      if (p.ok && p.value > 0) { any = true; assignments++; valves.add(col); }
    });
    if (any) modesSequenced++;
  }
  return { modesSequenced, valvesSequenced: valves.size, assignments };
}
