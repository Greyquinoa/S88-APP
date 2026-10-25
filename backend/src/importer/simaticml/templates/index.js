// templates/index.js — Template registry plus the generic "inspect a phase /
// apply a template to it" logic. A template module only has to export
// { id, label, generate, chainNames, ... }; everything that touches the stored
// phase blob (conflict detection, ID allocation, replacing chains and position
// texts, validation) lives here so further templates can be added by
// registering one more module.
'use strict';
const { attr, firstChild, allChildren, textOf, walk } = require('../parser');
const { resolveBlockContacts } = require('../project');
const {
  TemplateError, TemplateConflictError, createIdAllocator, el, controlValueNode,
  chainNode,
} = require('./builders');
const { validateContactUsage, validateIntegrity } = require('./validate');
const ephtCip = require('./ephtCip');

const REGISTRY = new Map([[ephtCip.id, ephtCip]]);
const DEFAULT_TEMPLATE_ID = ephtCip.id;

function getTemplate(templateId = DEFAULT_TEMPLATE_ID) {
  const template = REGISTRY.get(templateId);
  if (!template) throw new TemplateError(`Unknown template "${templateId}".`, 'TEMPLATE_UNKNOWN');
  return template;
}

// ── Reading a stored phase blob ─────────────────────────────────────────────
function locate(phaseBlob) {
  const phase = phaseBlob.node;
  const sequencing = firstChild(firstChild(phase, 'ObjectList'), 'Sequencing');
  const sequencingList = sequencing && firstChild(sequencing, 'ObjectList');
  const description = sequencingList && firstChild(sequencingList, 'EphEmParameterDescription');
  const descriptionList = description && firstChild(description, 'ObjectList');
  const folder = (type) => allChildren(descriptionList, 'EphEmParameterFolder').find((f) => attr(f, 'Type') === type) || null;
  return {
    phase, sequencingList, description,
    strategyFolder: folder('ControlStrategies'),
    controlValueFolder: folder('ControlValues'),
    positionTextFolder: folder('PositionTexts'),
    chains: allChildren(sequencingList, 'EphEmSequenceChain').filter((c) => attr(c, 'ContextObject') !== 'true'),
  };
}

function readStrategies(strategyFolder) {
  const list = strategyFolder && firstChild(strategyFolder, 'ObjectList');
  return allChildren(list, 'EphEmParameter')
    .filter((p) => attr(p, 'Type') === 'ControlStrategy')
    .map((p) => ({ name: attr(p, 'Name'), number: parseInt(textOf(firstChild(p, 'AttributeList'), 'Number'), 10) }));
}

function parameterNames(folder) {
  return allChildren(folder && firstChild(folder, 'ObjectList'), 'EphEmParameter').map((p) => attr(p, 'Name'));
}

// A chain only holds user content if it has a real step, a branching construct,
// or a pre-action the template does not itself create.
function isPopulated(chain, generatedPreActions) {
  const list = firstChild(chain, 'ObjectList');
  for (const child of list?.$$ || []) {
    const tag = child['#name'];
    if (tag === 'EphEmStep') {
      const al = firstChild(child, 'AttributeList');
      if (textOf(al, 'StartStep') !== 'true' && textOf(al, 'EndStep') !== 'true') return true;
    } else if (['EphEmSequenceSelection', 'EphEmSimultaneousSequences', 'EphEmLoop'].includes(tag)) {
      return true;
    } else if (tag === 'EphEmActions') {
      const actions = allChildren(firstChild(child, 'ObjectList'), 'EphEmAction');
      if (actions.some((a) => !generatedPreActions.includes(attr(a, 'Name')))) return true;
    }
  }
  return false;
}

function findConflicts(template, found, strategies) {
  const targetNames = template.chainNames(strategies);
  const populatedChains = found.chains
    .filter((c) => targetNames.includes(attr(c, 'Name')) && isPopulated(c, template.GENERATED_PRE_ACTIONS))
    .map((c) => attr(c, 'Name'));
  const positionTexts = parameterNames(found.positionTextFolder).length;
  return { positionTexts, populatedChains, any: positionTexts > 0 || populatedChains.length > 0 };
}

// ── Preconditions ───────────────────────────────────────────────────────────
function checkInputs(template, found, strategies, contacts) {
  if (!found.sequencingList || !found.description) throw new TemplateError('The phase has no sequence control / parameter description.');
  if (!found.positionTextFolder) throw new TemplateError('The phase has no PositionTexts parameter folder.');
  if (!found.controlValueFolder) throw new TemplateError('The phase has no ControlValues parameter folder.');
  if (!strategies.length) throw new TemplateError('The phase has no control strategies.');
  if (!contacts.length) throw new TemplateError('The phase has no block contacts (EquipmentModuleAssignment roles).');

  const unresolved = contacts.filter((c) => !c.moduleName).map((c) => c.role);
  if (unresolved.length) {
    throw new TemplateError(`Block contact(s) ${unresolved.join(', ')} do not resolve (by ID) to an EquipmentModule.`);
  }
  const duplicateRoles = contacts.map((c) => c.role).filter((r, i, all) => all.indexOf(r) !== i);
  if (duplicateRoles.length) throw new TemplateError(`Duplicate block contact role(s): ${[...new Set(duplicateRoles)].join(', ')}.`);

  const reserved = template.chainNames([]);
  const numbers = new Set();
  for (const { name, number } of strategies) {
    if (!Number.isInteger(number) || number < 1 || number > template.MAX_STRATEGY_NUMBER) {
      throw new TemplateError(`Control strategy "${name}" has number ${number}; the template supports 1..${template.MAX_STRATEGY_NUMBER}.`);
    }
    if (numbers.has(number)) throw new TemplateError(`Control strategy number ${number} is used more than once.`);
    numbers.add(number);
    if (reserved.includes(name)) throw new TemplateError(`Control strategy "${name}" collides with the template's "${name}" sequence.`);
  }
  if (new Set(strategies.map((s) => s.name)).size !== strategies.length) {
    throw new TemplateError('Control strategy names must be unique.');
  }
}

function collectIds(root) {
  const ids = new Set();
  const note = (node, tag) => {
    if (node.$?.ID) ids.add(node.$.ID);
    if (tag === 'AppId' && node.$?.Value) ids.add(node.$.Value);
  };
  note(root, root['#name']);
  walk(root, note);
  return ids;
}

// ── Public API ──────────────────────────────────────────────────────────────

/** What the UI needs to decide whether to offer the template button and whether an overwrite prompt is due. */
function getTemplateStatus(phaseBlob, templateId = DEFAULT_TEMPLATE_ID) {
  const template = getTemplate(templateId);
  const found = locate(phaseBlob);
  const base = { templateId: template.id, label: template.label };

  const strategies = found.strategyFolder ? readStrategies(found.strategyFolder) : [];
  const contacts = resolveBlockContacts(found.phase);
  if (!found.sequencingList || !found.description || !found.positionTextFolder) {
    return { ...base, available: false, reason: 'No sequence control found in this phase.' };
  }
  if (!strategies.length) return { ...base, available: false, reason: 'The phase has no control strategies.' };
  if (!contacts.length) return { ...base, available: false, reason: 'The phase has no block contacts.' };

  const conflicts = findConflicts(template, found, strategies);
  return {
    ...base, available: true,
    strategies: strategies.length, contacts: contacts.length,
    existing: { positionTexts: conflicts.positionTexts, populatedChains: conflicts.populatedChains },
    requiresOverwrite: conflicts.any,
  };
}

/**
 * Apply a template to a stored phase blob. Returns { blob, report } with the
 * blob deep-cloned (the input is never mutated); throws TemplateConflictError
 * when content exists and `overwrite` is false, TemplateError on invalid
 * input or failed validation.
 */
function applyTemplate(phaseBlob, { templateId = DEFAULT_TEMPLATE_ID, overwrite = false, usedIds = [], rng = Math.random } = {}) {
  const template = getTemplate(templateId);
  const blob = JSON.parse(JSON.stringify(phaseBlob));
  const found = locate(blob);

  const strategies = found.strategyFolder ? readStrategies(found.strategyFolder) : [];
  const contacts = resolveBlockContacts(found.phase);
  checkInputs(template, found, strategies, contacts);

  const conflicts = findConflicts(template, found, strategies);
  if (conflicts.any && !overwrite) throw new TemplateConflictError({ positionTexts: conflicts.positionTexts, populatedChains: conflicts.populatedChains });

  const existingIds = collectIds(found.phase);
  const prefixSource = attr(found.description, 'ID') || attr(found.chains[0], 'ID');
  const prefix = /^(ESIT_[0-9A-F]+)_/i.exec(prefixSource || '');
  if (!prefix) throw new TemplateError('Cannot derive the phase\'s ID prefix from its existing objects.');
  const ids = createIdAllocator({ usedIds: [...existingIds, ...usedIds], esitPrefix: prefix[1], rng });

  const generated = template.generate({ ids, strategies: [...strategies].sort((a, b) => a.number - b.number), roles: contacts.map((c) => c.role) });
  validateContactUsage(generated, contacts);
  validateIntegrity(generated, new Set([...existingIds, ...usedIds]));

  // Control value the generated actions and conditions refer to.
  const { name: valueName, dataType } = template.MODE_CONTROL_VALUE;
  let addedControlValue = false;
  if (!parameterNames(found.controlValueFolder).includes(valueName)) {
    let list = firstChild(found.controlValueFolder, 'ObjectList');
    if (!list) { list = el('ObjectList', null, []); found.controlValueFolder.$$ = [...(found.controlValueFolder.$$ || []), list]; }
    list.$$ = [...(list.$$ || []), controlValueNode(ids, valueName, dataType)];
    addedControlValue = true;
  }

  // Position texts: replace the whole folder content.
  const textList = el('ObjectList', null, generated.positionTexts);
  found.positionTextFolder.$$ = [...(found.positionTextFolder.$$ || []).filter((c) => c['#name'] !== 'ObjectList'), textList];

  // Chains: refill an existing chain in place (keeping its ID, AppId and attributes), append missing ones.
  const chainReport = [];
  for (const { name, objectList } of generated.chains) {
    const existing = found.chains.find((c) => attr(c, 'Name') === name);
    if (existing) {
      existing.$$ = [...(existing.$$ || []).filter((c) => c['#name'] !== 'ObjectList'), objectList];
    } else {
      found.sequencingList.$$ = [...(found.sequencingList.$$ || []), chainNode(ids, name, objectList)];
    }
    chainReport.push({ name, replaced: !!existing });
  }

  return {
    blob,
    report: { template: template.id, positionTexts: generated.positionTexts.length, chains: chainReport, addedControlValue, contacts: contacts.map((c) => c.role) },
  };
}

module.exports = {
  REGISTRY, DEFAULT_TEMPLATE_ID, getTemplate, getTemplateStatus, applyTemplate,
  collectIds, locate, TemplateError, TemplateConflictError,
};
