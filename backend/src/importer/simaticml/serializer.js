// importer/simaticml/serializer.js — Reconstruct SimaticML XML text from the
// JS tree shape produced by parser.js (preserveChildrenOrder + explicitChildren
// xml2js output). xml2js's own Builder does not understand that shape (it
// treats the `$$`/`#name` bookkeeping keys as literal child tags), so this is
// a small hand-rolled writer that walks `$$` in true document order instead.
'use strict';

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>';

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Serialize one parsed element node (as produced by parser.js) back to XML,
 * indenting with tabs to match the original file's formatting style.
 */
function serializeNode(tagName, node, depth, out) {
  const indent = '\t'.repeat(depth);
  const attrs = node.$ || {};
  const attrStr = Object.keys(attrs)
    .map(name => ` ${name}="${escapeAttr(attrs[name])}"`)
    .join('');

  const children = node.$$;
  const hasText = typeof node._ === 'string' && node._.length > 0;

  if (Array.isArray(children) && children.length > 0) {
    out.push(`${indent}<${tagName}${attrStr}>`);
    for (const child of children) {
      serializeNode(child['#name'], child, depth + 1, out);
    }
    out.push(`${indent}</${tagName}>`);
  } else if (hasText) {
    out.push(`${indent}<${tagName}${attrStr}>${escapeText(node._)}</${tagName}>`);
  } else {
    out.push(`${indent}<${tagName}${attrStr}/>`);
  }
}

/**
 * Serialize a full document tree (as returned by parser.js's
 * parseSimaticMLBuffer -> { rootKey, document }) back into a complete XML file.
 */
function serializeDocument(rootKey, document) {
  const out = [XML_DECL];
  serializeNode(rootKey, document, 0, out);
  return out.join('\n') + '\n';
}

/**
 * Serialize a single node (e.g. one EquipmentPhase's stored subtree) as a
 * standalone fragment (no XML declaration), used when composing a synthetic
 * envelope for single-phase export.
 */
function serializeFragment(tagName, node, depth = 0) {
  const out = [];
  serializeNode(tagName, node, depth, out);
  return out.join('\n');
}

function attrString(attrs) {
  return Object.keys(attrs || {})
    .map(name => ` ${name}="${escapeAttr(attrs[name])}"`)
    .join('');
}

/**
 * Wrap one or more EquipmentPhase subtrees into a minimal, standalone, valid
 * SimaticML file: Document > Project > ObjectList > ProjectLibrary >
 * ObjectList > Templates > ObjectList > PlantHierarchyFolder[phases].
 * Reuses the envelope attributes captured at import time (store.js's
 * captureDocumentInfo) so headers match what the original file had.
 */
function serializeEnvelope(documentInfo, phaseBlobs) {
  const rootKey = documentInfo.rootKey || 'Document';
  const out = [XML_DECL];
  const indent = (n) => '\t'.repeat(n);

  out.push(`${indent(0)}<${rootKey}${documentInfo.documentXmlns ? ` xmlns="${escapeAttr(documentInfo.documentXmlns)}"` : ''}>`);
  const diAttrs = attrString(documentInfo.documentInfo);
  out.push(`${indent(1)}<DocumentInfo${diAttrs}/>`);
  out.push(`${indent(1)}<Project${attrString(documentInfo.project)}>`);
  out.push(`${indent(2)}<ObjectList>`);
  out.push(`${indent(3)}<ProjectLibrary${attrString(documentInfo.projectLibrary)}>`);
  out.push(`${indent(4)}<ObjectList>`);
  out.push(`${indent(5)}<Templates${attrString(documentInfo.templates)}>`);
  out.push(`${indent(6)}<ObjectList>`);
  for (const blob of phaseBlobs) {
    out.push(serializeFragment(blob.tag, blob.node, 7));
  }
  out.push(`${indent(6)}</ObjectList>`);
  out.push(`${indent(5)}</Templates>`);
  out.push(`${indent(4)}</ObjectList>`);
  out.push(`${indent(3)}</ProjectLibrary>`);
  out.push(`${indent(2)}</ObjectList>`);
  out.push(`${indent(1)}</Project>`);
  out.push(`${indent(0)}</${rootKey}>`);

  return out.join('\n') + '\n';
}

/**
 * Prune a parsed document tree in place so only EquipmentPhase folders whose
 * folder ID is in `keepFolderIds` remain (everything else — enumerations,
 * global declarations, other library types, message types, etc. — is left
 * untouched, since exported phases still reference that shared library
 * content). Returns a new tree; does not mutate the input.
 */
function pruneToSelectedPhases(document, keepFolderIds) {
  const keepSet = new Set(keepFolderIds);

  // serializeDocument only ever reads `$$` (true document order) to produce
  // output, so pruning only needs to rebuild `$$` correctly — the per-tag
  // grouped arrays (e.g. node.PlantHierarchyFolder) are dead weight for
  // serialization. Cloning both from the same source nodes independently
  // caused an exponential blowup (OOM on a 500KB file), since every nested
  // level re-cloned each child twice. Cloning only `$$`, once per node, is
  // linear in tree size.
  function cloneAndPrune(node) {
    if (node === null || typeof node !== 'object') return node;

    const isPhaseFolder = node['#name'] === 'PlantHierarchyFolder' && node.$?.Type === 'EquipmentPhase';
    if (isPhaseFolder && !keepSet.has(node.$?.ID)) return undefined;

    const out = { '#name': node['#name'] };
    if (node.$) out.$ = node.$;
    if (typeof node._ === 'string') out._ = node._;

    if (Array.isArray(node.$$)) {
      out.$$ = node.$$
        .map(cloneAndPrune)
        .filter(child => child !== undefined);
    }

    return out;
  }

  return cloneAndPrune(document);
}

module.exports = {
  XML_DECL,
  serializeDocument,
  serializeFragment,
  serializeEnvelope,
  pruneToSelectedPhases,
};
