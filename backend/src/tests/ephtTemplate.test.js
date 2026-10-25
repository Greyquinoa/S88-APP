'use strict';

// EPH template generation tests (pure — no DB, no server).
// Reference: EPH_CIP_TANK; shell fixture: EPH_CHROMA (both extracted from ExampleLib.XML).
// Run: node src/tests/ephtTemplate.test.js   (or: npm run test:epht-template)

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { parseSimaticMLBuffer, findEquipmentPhases, attr, firstChild, allChildren, textOf, walk } = require('../importer/simaticml/parser');
const { buildPhaseBlob } = require('../importer/simaticml/store');
const { projectSfc } = require('../importer/simaticml/project');
const { serializeEnvelope } = require('../importer/simaticml/serializer');
const {
  getTemplateStatus, applyTemplate, collectIds, locate, TemplateError, TemplateConflictError,
} = require('../importer/simaticml/templates');
const { el, createIdAllocator, stepNode, transitionNode, startConditionNode } = require('../importer/simaticml/templates/builders');
const ephtCip = require('../importer/simaticml/templates/ephtCip');
const { validateContactUsage, rolesReferenced } = require('../importer/simaticml/templates/validate');

const FIXTURES = path.join(__dirname, 'fixtures');
const clone = (x) => JSON.parse(JSON.stringify(x));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function loadPhase(file) {
  const { document } = await parseSimaticMLBuffer(fs.readFileSync(path.join(FIXTURES, file)));
  const phases = findEquipmentPhases(document);
  assert.equal(phases.length, 1, `${file} should hold exactly one phase`);
  return buildPhaseBlob(phases[0].node);
}

// ── Structural comparison: everything except IDs / AppIds; links become "<block>.<variable>" ──
function linkLabels(root) {
  const labels = new Map();
  walk(root, (block) => {
    for (const cv of allChildren(firstChild(block, 'ObjectList'), 'ControlVariable')) {
      labels.set(attr(cv, 'ID'), `${attr(block, 'Name')}.${attr(cv, 'Name')}`);
    }
  });
  return labels;
}

function canon(node, labels) {
  const tag = node['#name'];
  if (tag === 'AppId') return null;
  const attrs = { ...(node.$ || {}) };
  delete attrs.ID;
  if (attrs.TargetID) attrs.TargetID = labels.get(attrs.TargetID.replace(/^#/, '')) || `UNRESOLVED ${attrs.TargetID}`;
  if (tag === 'EphEmCondition') delete attrs.Name; // free-form label (the reference even has a typo in one)
  const out = { tag, attrs };
  if (typeof node._ === 'string' && node._ !== '') out.text = node._;
  const kids = (node.$$ || []).map((c) => canon(c, labels)).filter(Boolean);
  if (kids.length) out.kids = kids;
  return out;
}

const canonical = (node) => canon(node, linkLabels(node));
const chainByName = (blob, name) => locate(blob).chains.find((c) => attr(c, 'Name') === name);
const chainNames = (blob) => locate(blob).chains.map((c) => attr(c, 'Name')).sort();
const positionTextNames = (blob) => allChildren(firstChild(locate(blob).positionTextFolder, 'ObjectList'), 'EphEmParameter').map((p) => attr(p, 'Name'));

// ── Shell derived from the reference: same strategies and block contacts, nothing generated ──
function buildShellFrom(reference) {
  const shell = clone(reference);
  const found = locate(shell);
  found.positionTextFolder.$$ = (found.positionTextFolder.$$ || []).filter((c) => c['#name'] !== 'ObjectList');
  const ids = createIdAllocator({ usedIds: [...collectIds(found.phase)], esitPrefix: /^(ESIT_[0-9A-F]+)_/.exec(attr(found.description, 'ID'))[1], rng: mulberry32(7) });
  for (const chain of found.chains) {
    const list = firstChild(chain, 'ObjectList');
    list.$$ = [startConditionNode(ids), stepNode(ids, { name: 'START', kind: 'start' }), transitionNode(ids, 'T001'), stepNode(ids, { name: 'END', kind: 'end' })];
  }
  return shell;
}

// The reference deliberately differs from the template in two process-specific places.
function reference_withoutProcessSpecificParts(reference) {
  const ref = clone(reference);
  const cip = chainByName(ref, 'CIP');
  const list = firstChild(cip, 'ObjectList');
  const preActions = list.$$.find((c) => c['#name'] === 'EphEmActions');
  const preList = firstChild(preActions, 'ObjectList');
  preList.$$ = preList.$$.filter((a) => attr(a, 'Name') !== 'ParamUpdate');

  const conditionOf = (transitionName) => firstChild(firstChild(list.$$.find((c) => attr(c, 'Name') === transitionName), 'ObjectList'), 'EphEmCondition');
  conditionOf('T01010').$$ = clone(conditionOf('T01020').$$);
  return ref;
}

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); console.log('  ok   ' + name); }
  catch (e) { results.push([false, name]); console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').join('\n       ')); }
}

(async () => {
  const reference = await loadPhase('EPH_CIP_TANK.xml');
  const chroma = await loadPhase('EPH_CHROMA.xml');
  const shell = buildShellFrom(reference);
  const options = (extra = {}) => ({ rng: mulberry32(42), ...extra });

  console.log('EPH template generation');

  await test('reference fixture has the expected shape', () => {
    assert.deepEqual(chainNames(reference), ['CIP', 'END', 'Init']);
    assert.equal(positionTextNames(reference).length, 7);
    assert.deepEqual(getTemplateStatus(shell).existing, { positionTexts: 0, populatedChains: [] });
  });

  await test('generated chains match EPH_CIP_TANK structurally (CIP, END, Init)', () => {
    const { blob } = applyTemplate(shell, options());
    const expected = reference_withoutProcessSpecificParts(reference);
    for (const name of ['CIP', 'END', 'Init']) {
      assert.deepEqual(canonical(chainByName(blob, name)), canonical(chainByName(expected, name)), `chain ${name} differs from reference`);
    }
  });

  await test('generated position texts match the reference (7 texts, same names/numbers/texts)', () => {
    const { blob, report } = applyTemplate(shell, options());
    assert.equal(report.positionTexts, 7);
    assert.deepEqual(canonical(locate(blob).positionTextFolder), canonical(locate(reference).positionTextFolder));
  });

  await test('IDs are unique and follow the existing ID / AppId scheme', () => {
    const before = collectIds(locate(shell).phase);
    const { blob } = applyTemplate(shell, options());
    const all = [];
    const problems = [];
    walk(blob.node, (node) => {
      const id = attr(node, 'ID');
      if (!id) return;
      all.push(id);
      if (before.has(id)) return;
      if (!/^(ESIT_[0-9A-F]+_000F|DT0010)[0-9A-F]{12}$/.test(id)) problems.push(`odd ID ${id}`);
      const appId = firstChild(node, 'AppId');
      if (appId && attr(appId, 'Value') !== 'DT0000' + id.slice(-12)) problems.push(`AppId mismatch for ${id}`);
      if (/^ESIT_/.test(id) && attr(node, 'Version') !== 'V1.0') problems.push(`missing Version on ${id}`);
    });
    assert.deepEqual(problems, []);
    assert.equal(new Set(all).size, all.length, 'duplicate IDs in generated phase');
    const prefixes = new Set(all.filter((i) => i.startsWith('ESIT_')).map((i) => i.split('_000F')[0]));
    assert.equal(prefixes.size, 1, 'all ESIT IDs share the phase prefix');
  });

  await test('same seed gives identical output', () => {
    assert.equal(JSON.stringify(applyTemplate(shell, options()).blob), JSON.stringify(applyTemplate(shell, options()).blob));
  });

  await test('input blob is not mutated', () => {
    const snapshot = JSON.stringify(shell);
    applyTemplate(shell, options());
    assert.equal(JSON.stringify(shell), snapshot);
  });

  await test('re-applying warns instead of duplicating, and overwrite regenerates the same content', () => {
    const first = applyTemplate(shell, options()).blob;
    assert.equal(getTemplateStatus(first).requiresOverwrite, true);
    assert.throws(() => applyTemplate(first, options()), (e) => {
      assert.ok(e instanceof TemplateConflictError);
      assert.equal(e.conflicts.positionTexts, 7);
      assert.deepEqual(e.conflicts.populatedChains.sort(), ['CIP', 'END', 'Init']);
      return true;
    });
    const second = applyTemplate(first, options({ overwrite: true, rng: mulberry32(99) })).blob;
    assert.deepEqual(chainNames(second), ['CIP', 'END', 'Init']);
    assert.equal(positionTextNames(second).length, 7);
    for (const name of ['CIP', 'END', 'Init']) {
      assert.deepEqual(canonical(chainByName(second, name)), canonical(chainByName(first, name)));
      assert.equal(attr(chainByName(second, name), 'ID'), attr(chainByName(first, name), 'ID'), 'chain keeps its ID');
    }
    assert.equal(allChildren(firstChild(chainByName(second, 'END'), 'ObjectList'), 'EphEmActions').length, 1, 'no duplicated pre-actions');
  });

  console.log('EPH_CHROMA shell (3 strategies, 3 block contacts)');

  await test('shell is offered the template; stale position texts need confirmation, placeholder chains do not', () => {
    const status = getTemplateStatus(chroma);
    assert.equal(status.available, true);
    assert.equal(status.strategies, 3);
    assert.equal(status.contacts, 3);
    assert.deepEqual(status.existing, { positionTexts: 7, populatedChains: [] });
    assert.throws(() => applyTemplate(chroma, options()), TemplateConflictError);
  });

  const filled = applyTemplate(chroma, options({ overwrite: true }));

  await test('generates one chain per strategy plus END and Init, reusing the shell chains', () => {
    assert.deepEqual(chainNames(filled.blob), ['CHROMA', 'END', 'INLET', 'Init', 'OUTLET']);
    for (const name of chainNames(chroma)) {
      assert.equal(attr(chainByName(filled.blob, name), 'ID'), attr(chainByName(chroma, name), 'ID'));
    }
    assert.ok(filled.report.chains.every((c) => c.replaced));
  });

  await test('strategy chains use the S0n/T0n numbering and "<strategy> Start/End" descriptions', () => {
    const sfc = projectSfc(filled.blob);
    const chain = (name) => sfc.chains.find((c) => c.chainName === name);
    strategiesOf(chroma).forEach(({ name, number }) => {
      const items = chain(name).sequence;
      const steps = items.filter((i) => i.type === 'step');
      const n = String(number).padStart(2, '0');
      assert.deepEqual(items.map((i) => i.name), ['START', `T${n}000`, `S${n}001`, `T${n}001`, `S${n}002`, `T${n}002`, `S${n}010`, `T${n}010`, `S${n}020`, `T${n}020`, 'END']);
      assert.deepEqual(steps.map((s) => s.comment), ['', 'EMT Acquire', 'EMT Start', `${name} Start`, `${name} End`, '']);
    });
    assert.deepEqual(chain('END').sequence.map((i) => i.name), ['START', 'T25000', 'S25010', 'T25010', 'S25020', 'T25021', 'END']);
    assert.deepEqual(chain('Init').sequence.map((i) => i.name), ['START', 'T00000', 'S00010', 'T00010', 'END']);
  });

  await test('position texts: 3 + 4n, parameterised by strategy names', () => {
    const names = positionTextNames(filled.blob);
    assert.equal(names.length, 15);
    assert.deepEqual(names, [...names].sort());
    const texts = Object.fromEntries(allChildren(firstChild(locate(filled.blob).positionTextFolder, 'ObjectList'), 'EphEmParameter')
      .map((p) => [attr(p, 'Name'), textOf(firstChild(p, 'AttributeList'), 'Text')]));
    assert.equal(texts.S00010, 'Init');
    assert.equal(texts.S01010, 'CHROMA Start');
    assert.equal(texts.S02020, 'INLET End');
    assert.equal(texts.S03001, 'EMT Acquire');
    assert.equal(texts.S25020, 'EMT Abort Reset Release');
    assert.ok(!Object.values(texts).some((t) => /CIP/.test(t)), 'stale CIP texts are gone');
  });

  await test('acquire step has one EMAQAcquire statement per block contact, Type=Byte/Now', () => {
    const acquire = projectSfc(filled.blob).chains.find((c) => c.chainName === 'INLET').sequence.find((i) => i.name === 'S02001');
    const tree = acquire.actions.find((a) => a.name === 'EMT_Acquire').tree;
    assert.equal(tree.label, 'STATEMENT_LIST');
    assert.deepEqual(tree.children.map((c) => c.role), ['STATEMENT1', 'STATEMENT2', 'STATEMENT3']);
    assert.deepEqual(tree.children.map((c) => c.label), ['EMT_AGIT.EMAQAcquire', 'EMT_DNS.EMAQAcquire', 'EMT_UPS.EMAQAcquire']);
    for (const child of tree.children) assert.deepEqual(child.params, [{ name: 'Type', dataType: 'Byte', interconnection: 'Now' }]);
  });

  await test('every contact is referenced in every chain that uses contacts; Init has none', () => {
    const roles = ['EMT_AGIT', 'EMT_DNS', 'EMT_UPS'];
    for (const name of ['CHROMA', 'INLET', 'OUTLET', 'END']) {
      assert.deepEqual([...rolesReferenced(chainByName(filled.blob, name))].sort(), roles, name);
    }
    assert.equal(rolesReferenced(chainByName(filled.blob, 'Init')).size, 0);
  });

  await test('strategies, parameters and setpoints are untouched', () => {
    const folders = ['strategyFolder', 'controlValueFolder'];
    for (const f of folders) assert.deepEqual(canonical(locate(filled.blob)[f]), canonical(locate(chroma)[f]));
    const params = (blob) => allChildren(firstChild(locate(blob).description, 'ObjectList'), 'EphEmParameterFolder')
      .filter((f) => ['Parameters', 'Setpoints'].includes(attr(f, 'Type')));
    assert.deepEqual(params(filled.blob).map(canonical), params(chroma).map(canonical));
    assert.equal(filled.report.addedControlValue, false);
  });

  await test('result serialises to XML that parses back with all five chains', async () => {
    const documentInfo = { rootKey: 'Document', documentXmlns: '', documentInfo: {}, project: {}, projectLibrary: {}, templates: {} };
    const xml = serializeEnvelope(documentInfo, [filled.blob]);
    const { document } = await parseSimaticMLBuffer(Buffer.from(xml));
    const [{ node }] = findEquipmentPhases(document);
    assert.equal(projectSfc(buildPhaseBlob(node)).chains.length, 5);
    const ids = [...xml.matchAll(/ ID="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'IDs unique in exported XML');
  });

  console.log('Block contacts in any number');

  await test('two contacts and four contacts both yield complete, consistent output', () => {
    const withRoles = (roles) => {
      const phase = clone(chroma);
      const found = locate(phase);
      const list = firstChild(found.phase, 'ObjectList');
      const assignments = allChildren(list, 'EquipmentModuleAssignment');
      const moduleId = attr(firstChild(firstChild(assignments[0], 'LinkList'), 'AssignedEquipmentModule'), 'TargetID');
      list.$$ = list.$$.filter((c) => c['#name'] !== 'EquipmentModuleAssignment');
      roles.forEach((role, i) => list.$$.push(el('EquipmentModuleAssignment', { ID: `DT00100072500FF0${i}` }, [
        el('AttributeList', null, [{ '#name': 'Role', _: role }]),
        el('LinkList', null, [el('AssignedEquipmentModule', { TargetID: moduleId })]),
      ])));
      return phase;
    };
    for (const roles of [['EMT_AGIT', 'EMT_X'], ['EMT_A', 'EMT_B', 'EMT_C', 'EMT_D']]) {
      const { blob } = applyTemplate(withRoles(roles), options({ overwrite: true }));
      for (const name of ['CHROMA', 'END']) assert.deepEqual([...rolesReferenced(chainByName(blob, name))].sort(), [...roles].sort());
      const acquire = projectSfc(blob).chains.find((c) => c.chainName === 'CHROMA').sequence.find((i) => i.name === 'S01001');
      assert.equal(acquire.actions.find((a) => a.name === 'EMT_Acquire').tree.children.length, roles.length);
      assert.ok(!JSON.stringify(blob).includes('EMT_UPS'), 'no leftover hard-coded contact');
    }
  });

  console.log('Validation and error handling');

  const ids = () => createIdAllocator({ usedIds: [], esitPrefix: 'ESIT_000F0017200038FD', rng: mulberry32(1) });
  const generated = ephtCip.generate({ ids: ids(), strategies: [{ name: 'CIP', number: 1 }], roles: ['EMT_AGIT', 'EMT_DNS'] });
  const contacts = (...roles) => roles.map((role) => ({ role }));

  await test('validator fails loudly for a contact that is never referenced', () => {
    assert.throws(() => validateContactUsage(generated, contacts('EMT_AGIT', 'EMT_DNS', 'EMT_UPS')), /EMT_UPS/);
  });

  await test('validator fails loudly for a referenced contact that does not exist', () => {
    assert.throws(() => validateContactUsage(generated, contacts('EMT_AGIT')), /references block contact "EMT_DNS", which the phase does not have/);
  });

  await test('validator passes for the matching contact set', () => {
    validateContactUsage(generated, contacts('EMT_AGIT', 'EMT_DNS'));
  });

  await test('missing EMT_MODE_UPD_Q control value is added exactly once', () => {
    const phase = clone(chroma);
    const folder = locate(phase).controlValueFolder;
    firstChild(folder, 'ObjectList').$$ = [];
    const { blob, report } = applyTemplate(phase, options({ overwrite: true }));
    assert.equal(report.addedControlValue, true);
    const values = allChildren(firstChild(locate(blob).controlValueFolder, 'ObjectList'), 'EphEmParameter');
    assert.deepEqual(values.map((v) => attr(v, 'Name')), ['EMT_MODE_UPD_Q']);
  });

  await test('invalid phases are rejected with a clear error', () => {
    const noContacts = clone(chroma);
    const list = firstChild(locate(noContacts).phase, 'ObjectList');
    list.$$ = list.$$.filter((c) => c['#name'] !== 'EquipmentModuleAssignment');
    assert.throws(() => applyTemplate(noContacts, options({ overwrite: true })), /no block contacts/);
    assert.equal(getTemplateStatus(noContacts).available, false);

    const dangling = clone(chroma);
    const link = firstChild(firstChild(allChildren(firstChild(locate(dangling).phase, 'ObjectList'), 'EquipmentModuleAssignment')[0], 'LinkList'), 'AssignedEquipmentModule');
    link.$.TargetID = '#DOES_NOT_EXIST';
    assert.throws(() => applyTemplate(dangling, options({ overwrite: true })), /do not resolve \(by ID\)/);

    const tooHigh = clone(chroma);
    const strategy = allChildren(firstChild(locate(tooHigh).strategyFolder, 'ObjectList'), 'EphEmParameter')[0];
    firstChild(firstChild(strategy, 'AttributeList'), 'Number')._ = '25';
    assert.throws(() => applyTemplate(tooHigh, options({ overwrite: true })), (e) => e instanceof TemplateError && /supports 1\.\.24/.test(e.message));
  });

  const failed = results.filter(([ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();

function strategiesOf(blob) {
  const list = firstChild(locate(blob).strategyFolder, 'ObjectList');
  return allChildren(list, 'EphEmParameter').map((p) => ({ name: attr(p, 'Name'), number: parseInt(textOf(firstChild(p, 'AttributeList'), 'Number'), 10) }));
}
