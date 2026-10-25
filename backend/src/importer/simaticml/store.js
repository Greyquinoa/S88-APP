// importer/simaticml/store.js — Prepare the JSON blobs persisted per import
// and per EquipmentPhase.
//
// The only transformation applied is slimNode() (see parser.js): it drops the
// redundant grouped-by-tag-name arrays that xml2js's preserveChildrenOrder
// output carries alongside the true-document-order `$$` array. Nothing else
// is changed — attributes, child ordering, and text content are preserved
// losslessly, which is what makes exact round-trip export possible later
// (see serializer.js). Storing the raw (non-slimmed) tree was tried first and
// made a single ~500KB PCS7 export take minutes to JSON.stringify — slimming
// brings that down to well under a second.
'use strict';
const { slimNode } = require('./parser');

/**
 * Wrap one EquipmentPhase's raw parsed node into the JSON shape stored in
 * sfc_equipment_phases.phase_json. The tag name is captured alongside the
 * node so the serializer can reconstruct `<PlantHierarchyFolder>...</PlantHierarchyFolder>`
 * without guessing.
 */
function buildPhaseBlob(phaseNode) {
  return { tag: 'PlantHierarchyFolder', node: slimNode(phaseNode) };
}

/**
 * Wrap the full parsed document tree for storage on sfc_imports.raw_tree,
 * used later for whole-file export.
 */
function buildRawTreeBlob(rootKey, document) {
  return { rootKey, document: slimNode(document) };
}

/**
 * Capture the envelope attributes surrounding the Templates/PlantHierarchyFolder
 * layer (Document xmlns, Project attrs, ProjectLibrary attrs, Templates attrs)
 * so a single EquipmentPhase can later be re-wrapped into a standalone, valid
 * SimaticML file without needing the whole original tree in hand.
 *
 * PCS7 exports nest this Project > ObjectList > ProjectLibrary > ObjectList >
 * Templates > ObjectList > PlantHierarchyFolder path consistently in observed
 * samples; if a given export nests differently, fields simply come back empty
 * and single-phase export falls back to sensible defaults (see serializer.js).
 */
function captureDocumentInfo(rootKey, document) {
  const documentInfo = document.DocumentInfo?.[0]?.$ || {};
  const project = document.Project?.[0];
  const projectLibrary = project?.ObjectList?.[0]?.ProjectLibrary?.[0];
  const templates = projectLibrary?.ObjectList?.[0]?.Templates?.[0];

  return {
    rootKey,
    documentXmlns: document.$?.xmlns || '',
    documentInfo,
    project: project?.$ || {},
    projectLibrary: projectLibrary?.$ || {},
    templates: templates?.$ || {},
  };
}

module.exports = { buildPhaseBlob, buildRawTreeBlob, captureDocumentInfo };
