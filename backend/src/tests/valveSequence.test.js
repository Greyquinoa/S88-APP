'use strict';

// Valve sequencing (IEMT_SEQ) tests — pure, no DB, no server.
// Covers parsing, every validation rule, the Sequence-view inversion logic and
// XML generation (golden files), plus IEMT_MTX backward compatibility.
// Run: node src/tests/valveSequence.test.js   (or: npm run test:valve-sequence)
// Regenerate the IEMT_SEQ golden after an intended format change:
//   UPDATE_GOLDEN=1 node src/tests/valveSequence.test.js

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const seq = require('../services/valveSequence.mjs');
const { emitMatrixInstanceLines, resetCtr } = require('../xmlGenerator');

const FIXTURES = path.join(__dirname, 'fixtures');
const V = n => Array.from({ length: n }, (_, i) => `XV${101 + i}`);
const stepsOf = (cols, arr) => Object.fromEntries(cols.map((c, i) => [c, arr[i]]));
const codes = (res) => res.issues.map(i => i.code);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`); }
}

// ── Parsing ──────────────────────────────────────────────────────────────────
console.log('parseStep');
test('blank / null / undefined read as 0 (not in sequence)', () => {
  for (const raw of ['', '  ', null, undefined]) assert.deepEqual(seq.parseStep(raw), { ok: true, value: 0 });
});
test('integers from numbers and strings', () => {
  assert.deepEqual(seq.parseStep(3), { ok: true, value: 3 });
  assert.deepEqual(seq.parseStep(' 7 '), { ok: true, value: 7 });
  assert.deepEqual(seq.parseStep('-1'), { ok: true, value: -1 });   // range is validation's job
});
test('non-integers are rejected', () => {
  for (const raw of [2.5, '2.5', 'abc', '1e2', NaN, Infinity]) assert.equal(seq.parseStep(raw).ok, false, String(raw));
});

// ── Limits from the library block definition ─────────────────────────────────
console.log('resolveSeqLimits');
test('falls back to IEMT_MTX ModeXX slots when IEMT_SEQ is not in the library', () => {
  const l = seq.resolveSeqLimits({ mtxVars: ['Mode01', 'Mode02', 'Mode03', 'Mode04', 'Mode05', 'Mtx', 'MtxIn'] });
  assert.deepEqual(l, { maxModeSlots: 5, maxValves: null, source: 'IEMT_MTX' });
});
test('IEMT_SEQ definition wins over IEMT_MTX when it is in the library', () => {
  const l = seq.resolveSeqLimits({
    seqVars: ['Mode01', 'Mode08', 'Mode01.RCM12', 'Mtx', 'MtxIn'],
    mtxVars: ['Mode01', 'Mode05'],
  });
  assert.deepEqual(l, { maxModeSlots: 8, maxValves: 12, source: 'IEMT_SEQ' });
});
test('unknown library → no limits (checks skipped, nothing hardcoded)', () => {
  assert.deepEqual(seq.resolveSeqLimits({}), { maxModeSlots: null, maxValves: null, source: null });
});

// ── Validation ───────────────────────────────────────────────────────────────
console.log('validateSequence');
const limits5 = { maxModeSlots: 5, maxValves: null };

test('single mode, valid 1..5 → no issues', () => {
  const cols = V(5);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 4, steps: stepsOf(cols, [1, 2, 3, 4, 5]) }] }, {}, limits5);
  assert.deepEqual(r.issues, []);
});
test('multiple modes, each valid (incl. a mode with no steps) → no issues', () => {
  const cols = V(4);
  const r = seq.validateSequence({ columns: cols, modes: [
    { mode_nr: 1, steps: {} },
    { mode_nr: 2, steps: stepsOf(cols, [2, 1, 0, 3]) },
    { mode_nr: 3, steps: stepsOf(cols, [1, 2, 4, 3]) },
  ] }, {}, limits5);
  assert.deepEqual(r.issues, []);
});
test('mode with exactly 1 valve sequenced → no issues', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: stepsOf(cols, [0, 1, 0]) }] }, {}, limits5);
  assert.deepEqual(r.issues, []);
});
test('mode with the maximum number of valves (block limit 10) → no issues', () => {
  const cols = V(10);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: stepsOf(cols, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) }] },
    {}, { maxModeSlots: 5, maxValves: 10 });
  assert.deepEqual(r.issues, []);
});
test('more valves than the block has RCM slots → SEQ_LIMIT_VALVES error', () => {
  const cols = V(11);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: {} }] }, {}, { maxModeSlots: 5, maxValves: 10 });
  assert.deepEqual(codes(r), ['SEQ_LIMIT_VALVES']);
  assert.match(r.errors[0].message, /RCM01\.\.RCM10/);
});
test('mode number beyond the block slots → SEQ_LIMIT_MODE error', () => {
  const r = seq.validateSequence({ columns: V(2), modes: [{ mode_nr: 6, steps: {} }] }, {}, limits5);
  assert.deepEqual(codes(r), ['SEQ_LIMIT_MODE']);
  assert.match(r.errors[0].message, /no slot Mode06.*Mode01\.\.Mode05/);
});
test('same mode number twice → SEQ_DUP_MODE error', () => {
  const r = seq.validateSequence({ columns: V(2), modes: [{ mode_nr: 2, steps: {} }, { mode_nr: 2, steps: {} }] }, {}, limits5);
  assert.deepEqual(codes(r), ['SEQ_DUP_MODE']);
});
test('non-integer step → SEQ_NOT_INT with mode / valve / field reference', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 4, steps: stepsOf(cols, [1, '2.5', 0]) }] }, {}, limits5);
  assert.deepEqual(codes(r), ['SEQ_NOT_INT']);
  assert.equal(r.errors[0].ref, 'Mode 4 / XV102 (Mode04.RCM02)');
  assert.match(r.errors[0].message, /Mode 4 \/ XV102: step "2\.5" is not a whole number/);
});
test('step outside 0..number of valves → SEQ_RANGE error', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: stepsOf(cols, [1, 4, -1]) }] }, {}, limits5);
  assert.deepEqual(codes(r), ['SEQ_RANGE', 'SEQ_RANGE']);
  assert.match(r.errors[0].message, /step 4 is out of range — allowed 0\.\.3/);
});
test('duplicate steps → SEQ_DUPLICATE error naming both valves', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 2, steps: stepsOf(cols, [1, 2, 2]) }] }, {}, limits5);
  assert.deepEqual(codes(r), ['SEQ_DUPLICATE']);
  assert.match(r.errors[0].message, /step 2 is assigned to XV102 and XV103/);
  assert.deepEqual(r.errors[0].valves.map(v => v.field), ['Mode02.RCM02', 'Mode02.RCM03']);
});
test('duplicate steps are allowed with "allow parallel steps"', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 2, steps: stepsOf(cols, [1, 2, 2]) }] }, { allowParallel: true }, limits5);
  assert.deepEqual(r.issues, []);
});
test('gap in the sequence (1,2,4) → SEQ_GAP warning by default', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: stepsOf(cols, [1, 2, 3]) }] }, {}, limits5);
  assert.deepEqual(r.issues, []);   // sanity: 1,2,3 has no gap
  const cols4 = V(4);
  const g = seq.validateSequence({ columns: cols4, modes: [{ mode_nr: 1, steps: stepsOf(cols4, [1, 2, 4, 0]) }] }, {}, limits5);
  assert.deepEqual(codes(g), ['SEQ_GAP']);
  assert.equal(g.warnings.length, 1);
  assert.equal(g.errors.length, 0);
  assert.match(g.warnings[0].message, /step 3 is missing \(steps used: 1, 2, 4\)/);
});
test('sequence not starting at 1 is a gap too', () => {
  const cols = V(3);
  const g = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: stepsOf(cols, [2, 3, 0]) }] }, {}, limits5);
  assert.deepEqual(codes(g), ['SEQ_GAP']);
});
test('gaps become errors when "gaps are errors" is set', () => {
  const cols = V(4);
  const g = seq.validateSequence({ columns: cols, modes: [{ mode_nr: 1, steps: stepsOf(cols, [1, 2, 4, 0]) }] }, { gapsAreErrors: true }, limits5);
  assert.equal(g.errors.length, 1);
  assert.equal(g.errors[0].code, 'SEQ_GAP');
});
test('issues are grouped per mode for the view (byMode)', () => {
  const cols = V(3);
  const r = seq.validateSequence({ columns: cols, modes: [
    { mode_nr: 1, steps: stepsOf(cols, [1, 2, 3]) },
    { mode_nr: 2, steps: stepsOf(cols, [1, 1, 0]) },
  ] }, {}, limits5);
  assert.deepEqual(Object.keys(r.byMode), ['2']);
});
test('a step for a valve the matrix keeps closed is NOT flagged (no IEMT_MTX cross-check by design)', () => {
  const cols = V(2);
  const r = seq.validateSequence({ columns: cols, modes: [
    { mode_nr: 1, cells: { XV101: 100, XV102: 0 }, steps: stepsOf(cols, [1, 2]) },
  ] }, {}, limits5);
  assert.deepEqual(r.issues, []);
});

// ── Activation (backward compatibility) ─────────────────────────────────────
console.log('isSequenceActive');
test('off unless enabled AND at least one step > 0', () => {
  const modes = [{ mode_nr: 1, steps: { XV101: 1 } }];
  assert.equal(seq.isSequenceActive({ seq_enabled: false }, modes), false);
  assert.equal(seq.isSequenceActive({ seq_enabled: true }, [{ mode_nr: 1, steps: { XV101: 0 } }]), false);
  assert.equal(seq.isSequenceActive({ seq_enabled: true }, [{ mode_nr: 1 }]), false);
  assert.equal(seq.isSequenceActive({ seq_enabled: true }, modes), true);
});

// ── Sequence view logic ──────────────────────────────────────────────────────
console.log('orderSequence / describeSequence');
const names4 = ['Valve 1', 'Valve 2', 'Valve 3', 'Valve 4'];
test('normal order: steps 1,2,4,3 on valves 1..4 → Valve 1, 2, 4, 3', () => {
  const { chain } = seq.orderSequence(names4, stepsOf(names4, [1, 2, 4, 3]));
  assert.deepEqual(chain.map(g => g.valves.map(v => v.index + 1)), [[1], [2], [4], [3]]);
  assert.deepEqual(chain.map(g => g.step), [1, 2, 3, 4]);
  assert.equal(seq.describeSequence('Mode 4', chain), 'Mode 4: Valve 1 opens first, then Valve 2, then Valve 4, then Valve 3.');
  assert.equal(seq.formatChainCompact(chain), '1 → 2 → 4 → 3');
});
test('valve with step 0 is excluded from the chain and listed as not in sequence', () => {
  const r = seq.orderSequence(names4, stepsOf(names4, [1, 0, 2, 0]));
  assert.deepEqual(r.chain.map(g => g.valves[0].name), ['Valve 1', 'Valve 3']);
  assert.deepEqual(r.notInSequence.map(v => v.name), ['Valve 2', 'Valve 4']);
});
test('parallel valves are grouped in one step', () => {
  const { chain } = seq.orderSequence(names4, stepsOf(names4, [1, 2, 2, 3]));
  assert.equal(chain.length, 3);
  assert.deepEqual(chain[1].valves.map(v => v.name), ['Valve 2', 'Valve 3']);
  assert.equal(seq.formatChainCompact(chain), '1 → (2+3) → 4');
  assert.equal(seq.describeSequence('Mode 1', chain), 'Mode 1: Valve 1 opens first, then Valve 2 and Valve 3 together, then Valve 4.');
});
test('gap and duplicate are flagged for the view (via validation byMode)', () => {
  const r = seq.validateSequence({ columns: names4, modes: [{ mode_nr: 3, steps: stepsOf(names4, [1, 1, 4, 0]) }] }, {}, limits5);
  assert.deepEqual(r.byMode[3].map(i => i.code).sort(), ['SEQ_DUPLICATE', 'SEQ_GAP']);
});
test('invalid steps are kept out of the chain', () => {
  const r = seq.orderSequence(names4, stepsOf(names4, [1, 'x', -2, 0]));
  assert.deepEqual(r.invalid.map(v => v.name), ['Valve 2', 'Valve 3']);
  assert.equal(r.chain.length, 1);
});
test('empty / single-step descriptions', () => {
  assert.equal(seq.describeSequence('Mode 2', []), 'Mode 2: no valves are sequenced.');
  const { chain } = seq.orderSequence(names4, stepsOf(names4, [0, 1, 0, 0]));
  assert.equal(seq.describeSequence('Mode 2', chain), 'Mode 2: Valve 2 opens (only step).');
  assert.equal(seq.formatChainCompact([]), '—');
});
test('slot vs mode number: slot Mode01 with iModeNr=4 displays as "Mode 4"', () => {
  assert.equal(seq.modeDisplayName({ slot: 'Mode01', iModeNr: 4 }), 'Mode 4');
  assert.equal(seq.modeDisplayName({ mode_nr: 4, mode_name: 'Fill' }), 'Mode 4 – Fill');
});
test('valve labels fall back to "Valve N" for unnamed columns', () => {
  assert.equal(seq.valveLabel(['', 'XV2'], 0), 'Valve 1');
  assert.equal(seq.valveLabel(['', 'XV2'], 1), 'XV2');
});

// ── Generation ───────────────────────────────────────────────────────────────
console.log('generation');
const MATRIX_DEF = {
  instanceName: 'UNIT1_MTX', samplingTime: '100', columns: V(5),
  modes: [
    { mode_nr: 1, mode_name: 'Idle', cells: {} },
    { mode_nr: 4, mode_name: 'Fill', cells: stepsOf(V(5), [101, 101, 101, 101, 101]) },
  ],
};
const newCounters = () => ({ blocks: 0, vars: 0, msgs: 0, links: 0 });
function emit(def) {
  resetCtr();
  return emitMatrixInstanceLines(def, newCounters(), 'DT0003006D00FFFFFF').join('\r\n');
}

test('IEMT_SEQ: slot named like IEMT_MTX (Mode04), iModeNr = mode number, every RCM written (0 = not in sequence)', () => {
  const cols = V(3);
  const xml = emit({ instanceName: 'U', columns: cols, withSequence: true,
    modes: [{ mode_nr: 4, cells: {}, steps: { XV101: 2, XV103: 1 } }] });
  const seqPart = xml.slice(xml.indexOf('Name="IEMT_SEQ"'));
  const values = [...seqPart.matchAll(/Name="(Mode\d+|iModeNr|RCM\d+)"[\s\S]*?(?:<Value>(\d+)<\/Value>|<\/AttributeList>)/g)]
    .map(m => `${m[1]}=${m[2] ?? ''}`);
  assert.deepEqual(values, ['Mode04=', 'iModeNr=4', 'RCM01=2', 'RCM02=0', 'RCM03=1']);
});
test('summarizeSequence counts modes and valves for the per-instance log', () => {
  const cols = V(3);
  const s = seq.summarizeSequence({ columns: cols, modes: [
    { mode_nr: 1, steps: {} }, { mode_nr: 2, steps: { XV101: 1 } }, { mode_nr: 3, steps: { XV101: 1, XV102: 2 } },
  ] });
  assert.deepEqual(s, { modesSequenced: 2, valvesSequenced: 2, assignments: 3 });
});
test('backward compatibility: no sequence → IEMT_MTX output byte-identical to pre-feature version', () => {
  const golden = fs.readFileSync(path.join(FIXTURES, 'iemt_mtx_no_seq.golden.xml'), 'utf8');
  assert.equal(emit(MATRIX_DEF), golden);
  assert.equal(emit({ ...MATRIX_DEF, withSequence: false }), golden);
  // steps present but sequencing not switched on → still no IEMT_SEQ
  const withSteps = MATRIX_DEF.modes.map(m => ({ ...m, steps: { XV101: 1 } }));
  assert.equal(emit({ ...MATRIX_DEF, modes: withSteps }), golden);
});
test('golden: mode 4, RCM01..RCM05 → steps 1..5', () => {
  const cols = V(5);
  const modes = MATRIX_DEF.modes.map(m => m.mode_nr === 4 ? { ...m, steps: stepsOf(cols, [1, 2, 3, 4, 5]) } : m);
  const xml = emit({ ...MATRIX_DEF, modes: modes.filter(m => m.mode_nr === 4), withSequence: true });
  const goldenPath = path.join(FIXTURES, 'iemt_seq_mode4.golden.xml');
  if (process.env.UPDATE_GOLDEN) fs.writeFileSync(goldenPath, xml);
  assert.equal(xml, fs.readFileSync(goldenPath, 'utf8'));

  // Structural spot checks independent of the golden file
  assert.match(xml, /<PlantHierarchyFolder Name="IEMT_SEQ" Type="ControlModule"/);
  assert.match(xml, /<ProcessTagType>IEMT_MTX\\IEMT_SEQ<\/ProcessTagType>/);
  const mtxPart = xml.slice(xml.indexOf('Name="IEMT_MTX" Type'), xml.indexOf('Name="IEMT_SEQ"'));
  const seqPart = xml.slice(xml.indexOf('Name="IEMT_SEQ"'));
  assert.match(seqPart, /Name="Mode04"[\s\S]*?Name="iModeNr"[\s\S]*?<Value>4<\/Value>/);
  for (let i = 1; i <= 5; i++) {
    assert.match(seqPart, new RegExp(`Name="RCM0${i}"[^>]*>[\\s\\S]*?<Value>${i}</Value>`), `IEMT_SEQ RCM0${i} = ${i}`);
    assert.match(mtxPart, new RegExp(`Name="RCM0${i}"[^>]*>[\\s\\S]*?<Value>101</Value>`), `IEMT_MTX RCM0${i} keeps its command`);
  }
  // Same writer as IEMT_MTX: identical ModeXX structure once IDs, block name and values are
  // masked. Only the trailing variables differ (IEMT_MTX: Mtx, MtxIn — IEMT_SEQ: MtxIn, Q).
  const shape = part => part
    .replace(/ID="[^"]*"|Value="[^"]*"/g, '')
    .replace(/<Value>[^<]*<\/Value>/g, '<Value/>')
    .replace(/IEMT_(MTX|SEQ)/g, 'BLK')
    .split('</PlantHierarchyFolder>')[0]
    .split('<ControlVariable Name="Mtx')[0];
  assert.equal(shape(seqPart), shape(mtxPart));
  const tail = part => [...part.split('</PlantHierarchyFolder>')[0].matchAll(/Name="(Mtx|MtxIn|Q)" Type="(\w+)"/g)]
    .map(m => `${m[1]}:${m[2]}`);
  assert.deepEqual(tail(mtxPart), ['Mtx:VarOutput', 'MtxIn:VarInput']);
  assert.deepEqual(tail(seqPart), ['MtxIn:VarInput', 'Q:VarOutput']);
});

// ── Compared with a real PCS 7 export ───────────────────────────────────────
console.log('PCS 7 export');
test('generated IEMT_SEQ matches the block in a real PCS 7 export (AS01.XML), variable for variable', () => {
  const real = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'pcs7_export_iemt_seq.json'), 'utf8'));
  const cols = V(5);
  const modes = [1, 2, 3, 4, 5].map(nr => ({ mode_nr: nr, cells: {}, steps: stepsOf(cols, real.steps[nr]) }));
  const xml = emit({ instanceName: 'ANY_NAME', columns: cols, modes, withSequence: true });
  const part = xml.slice(xml.indexOf('<PlantHierarchyFolder Name="IEMT_SEQ"'));

  // block header
  assert.match(part, new RegExp(`Name="${real.block.name}" Type="${real.block.type}"`));
  assert.ok(part.includes(`<Comment>${real.block.comment}</Comment>`));
  assert.ok(part.includes(`<ProcessTagType>${real.block.processTagType}</ProcessTagType>`));

  // every variable: name, direction, datatype, value, in document order
  const re = /<ControlVariable Name="([^"]+)" Type="([^"]+)"[^>]*>\s*<AppId[^>]*\/>\s*<AttributeList>\s*<DataType>([^<]*)<\/DataType>(?:\s*<Value>([^<]*)<\/Value>)?\s*<VariableType>([^<]*)<\/VariableType>/g;
  const ours = [...part.split('</PlantHierarchyFolder>')[0].matchAll(re)]
    .map(m => ({ name: m[1], type: m[2], dataType: m[3], value: m[4] ?? null }));
  assert.deepEqual(ours, real.variables);
  assert.ok([...part.matchAll(re)].every(m => m[5] === 'Parameter'), 'VariableType Parameter');
  // no variables that the real block does not have
  assert.ok(!/Name="(EN|Mtx)"/.test(part.split('</PlantHierarchyFolder>')[0]));
});
test('the instance name is free: only the CM type and block names are fixed', () => {
  const cols = V(2);
  const xml = emit({ instanceName: 'MY_SEQUENCER_01', columns: cols, withSequence: true,
    modes: [{ mode_nr: 1, cells: {}, steps: { XV101: 1, XV102: 2 } }] });
  assert.match(xml, /<PlantHierarchyFolder Name="MY_SEQUENCER_01" Type="ControlModule"/);
});

// ── Shared module drift guard ───────────────────────────────────────────────
console.log('frontend copy');
test('frontend/src/valveSequence.js is identical to the backend module', () => {
  const back = fs.readFileSync(path.join(__dirname, '..', 'services', 'valveSequence.mjs'), 'utf8');
  const front = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'frontend', 'src', 'valveSequence.js'), 'utf8');
  assert.equal(front, back, 'copy backend/src/services/valveSequence.mjs → frontend/src/valveSequence.js');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
