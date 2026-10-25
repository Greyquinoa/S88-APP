// templates/validate.js — Post-generation checks. These throw instead of
// returning warnings: a template that silently drops a block contact, or
// references one the phase does not have, must never reach the database.
'use strict';
const { attr, textOf, walk } = require('../parser');
const { TemplateError } = require('./builders');

// Variable-name conventions the template uses to refer to a contact.
const VARIABLE_REF = /^(.+?)_(?:FbkOkCM|ModeNo_AO|ModeNo)$/;
const ASSIGNED_REF = /^(.+?)\.(?:SET_CMT|ModeNo)$/;

function rolesReferenced(node) {
  const roles = new Set();
  walk(node, (child, tag) => {
    if (tag !== 'AttributeList') return;
    const role = textOf(child, 'Role');
    if (role) roles.add(role);
    const byVariable = VARIABLE_REF.exec(textOf(child, 'BlockVariableReference'));
    if (byVariable) roles.add(byVariable[1]);
    const byParameter = ASSIGNED_REF.exec(textOf(child, 'AssignedParameter'));
    if (byParameter) roles.add(byParameter[1]);
  });
  return roles;
}

function findUnit(chainObjectList, kind, name) {
  const tag = kind === 'action' ? 'EphEmAction' : 'EphEmCondition';
  let found = null;
  walk(chainObjectList, (node, nodeTag) => {
    if (!found && nodeTag === tag && attr(node, 'Name') === name) found = node;
  });
  return found;
}

/**
 * Every block contact must be referenced by each unit the template marks as
 * contact-bearing, no unit may reference a contact the phase lacks, and every
 * contact must appear somewhere in the generated chains.
 */
function validateContactUsage({ chains, manifest }, contacts) {
  const expected = new Set(contacts.map((c) => c.role));
  const problems = [];
  const seen = new Set();

  for (const chain of chains) {
    for (const role of rolesReferenced(chain.objectList)) {
      seen.add(role);
      if (!expected.has(role)) {
        problems.push(`Chain "${chain.name}" references block contact "${role}", which the phase does not have.`);
      }
    }
  }

  for (const { chain, kind, name } of manifest) {
    const owner = chains.find((c) => c.name === chain);
    const unit = owner && findUnit(owner.objectList, kind, name);
    if (!unit) { problems.push(`Expected ${kind} "${name}" was not generated in chain "${chain}".`); continue; }
    const referenced = rolesReferenced(unit);
    const missing = [...expected].filter((role) => !referenced.has(role));
    if (missing.length) {
      problems.push(`${kind} "${name}" in chain "${chain}" does not reference block contact(s): ${missing.join(', ')}.`);
    }
  }

  for (const role of expected) {
    if (!seen.has(role)) problems.push(`Block contact "${role}" is not referenced anywhere in the generated sequences.`);
  }

  if (problems.length) {
    throw new TemplateError(`Block contact validation failed:\n - ${problems.join('\n - ')}`, 'TEMPLATE_VALIDATION');
  }
}

/** Generated IDs must be unique, and every interconnection must resolve inside its own action/condition. */
function validateIntegrity({ chains, positionTexts }, existingIds = new Set()) {
  const problems = [];
  const seen = new Set();
  const note = (id) => {
    if (!id) return;
    if (seen.has(id) || existingIds.has(id)) problems.push(`Duplicate ID ${id}.`);
    seen.add(id);
  };

  const roots = [...positionTexts, ...chains.map((c) => c.objectList)];
  for (const root of roots) {
    note(attr(root, 'ID'));
    walk(root, (node) => note(attr(node, 'ID')));
  }

  for (const chain of chains) {
    walk(chain.objectList, (unit, tag) => {
      if (tag !== 'EphEmAction' && tag !== 'EphEmCondition') return false;
      const variableIds = new Set();
      walk(unit, (node, nodeTag) => { if (nodeTag === 'ControlVariable') variableIds.add(attr(node, 'ID')); });
      walk(unit, (node, nodeTag) => {
        if (nodeTag !== 'InterconnectionSource') return;
        const target = attr(node, 'TargetID').replace(/^#/, '');
        if (!variableIds.has(target)) {
          problems.push(`Unresolved link ${target} in ${tag} "${attr(unit, 'Name')}" (chain "${chain.name}").`);
        }
      });
      return false;
    });
  }

  if (problems.length) throw new TemplateError(`Generated data failed integrity checks:\n - ${problems.join('\n - ')}`, 'TEMPLATE_VALIDATION');
}

module.exports = { validateContactUsage, validateIntegrity, rolesReferenced };
