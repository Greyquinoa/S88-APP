// importer/simaticml/extract.js — Build a lightweight manifest of the
// EquipmentPhases found in a parsed SimaticML tree, for the import-list /
// phase-picker screens (counts only, not the full phase subtree).
'use strict';
const { attr, walk, findEquipmentPhases } = require('./parser');

/**
 * Recursively count chains/steps/transitions/parameters within one
 * EquipmentPhase's parsed subtree.
 */
function summarizePhase(phaseNode) {
  let chainCount = 0;
  let stepCount = 0;
  let transitionCount = 0;
  let parameterCount = 0;

  walk(phaseNode, (node, tagName) => {
    if (tagName === 'EphEmSequenceChain') chainCount++;
    else if (tagName === 'EphEmStep') stepCount++;
    else if (tagName === 'EphEmTransition') transitionCount++;
    else if (tagName === 'EphEmParameter' && attr(node, 'ContextObject') !== 'true') parameterCount++;
  });

  return { chainCount, stepCount, transitionCount, parameterCount };
}

/**
 * Build the manifest for an entire parsed document: one entry per
 * EquipmentPhase found, with its folder id, name, breadcrumb path, and
 * summary counts.
 */
function extractManifest(document) {
  const phases = findEquipmentPhases(document);
  return phases.map(({ node, path }) => ({
    folderId: attr(node, 'ID'),
    name: attr(node, 'Name'),
    path,
    summary: summarizePhase(node),
  }));
}

module.exports = { summarizePhase, extractManifest };
