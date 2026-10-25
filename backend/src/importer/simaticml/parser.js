// importer/simaticml/parser.js — Parse a SimaticML (PCS7) XML export into a JS tree.
// Mirrors the xml2js options used by src/xmlParser.js so tag/attr shapes stay
// consistent across the codebase's two XML importers.
'use strict';
const xml2js = require('xml2js');
const { assertSafeXml } = require('../../auth/xmlSafety');

// preserveChildrenOrder + explicitChildren add a `$$` array (true document
// order, tag name via `#name`) alongside the normal per-tag-name arrays that
// xml2js produces by default. The SFC projector (project.js) needs true
// document order to correctly interleave Step/Transition/SimultaneousSequences
// siblings — xml2js's default per-tag grouping loses that interleaving.
const PARSE_OPTS = {
  explicitArray:        true,
  explicitCharkey:      false,
  preserveChildrenOrder: true,
  explicitChildren:      true,
  tagNameProcessors:    [xml2js.processors.stripPrefix],
  attrNameProcessors:   [xml2js.processors.stripPrefix],
};

function attr(el, name) {
  return el?.$?.[name] || '';
}

function childText(el, tag) {
  const node = el?.[tag]?.[0];
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'object') return (node._ || '').trim();
  return '';
}

/**
 * `$$`-native counterparts to attr()/childText(), for use anywhere a node may
 * have gone through slimNode() (i.e. anything read back from storage) and so
 * no longer carries the grouped-by-tag-name arrays that attr()/childText()'s
 * grouped-array-based lookups (`el[tag][0]`) rely on. Prefer these two in any
 * code (like project.js) that operates on stored phase_json/raw_tree blobs.
 */
function firstChild(node, tagName) {
  const ordered = node?.$$;
  if (!Array.isArray(ordered)) return null;
  return ordered.find(c => c && c['#name'] === tagName) || null;
}

function allChildren(node, tagName) {
  const ordered = node?.$$;
  if (!Array.isArray(ordered)) return [];
  return ordered.filter(c => c && c['#name'] === tagName);
}

function textOf(el, tagName) {
  const node = firstChild(el, tagName);
  if (!node) return '';
  return (node._ || '').trim();
}

/**
 * Parse a SimaticML XML buffer/string into its full JS tree.
 * Returns { root, document } where `root` is the raw xml2js output
 * (single top-level key, typically "Document") and `document` is that
 * top-level node's contents.
 */
async function parseSimaticMLBuffer(buffer) {
  assertSafeXml(buffer);
  const root = await xml2js.parseStringPromise(buffer, PARSE_OPTS);
  const rootKey = Object.keys(root)[0];
  const document = root[rootKey];
  return { root, rootKey, document };
}

/**
 * Recursively walk a parsed xml2js (sub)tree, invoking
 * `visit(node, tagName): boolean|void` for every element node found, in true
 * document order (via the `$$` array added by preserveChildrenOrder +
 * explicitChildren). If `visit` returns `false`, that node's children are not
 * traversed (lets a caller stop descent at a boundary, e.g. a phase folder).
 */
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  const ordered = node.$$;
  if (Array.isArray(ordered)) {
    for (const child of ordered) {
      if (!child || typeof child !== 'object') continue;
      const tagName = child['#name'];
      const descend = visit(child, tagName);
      if (descend !== false) walk(child, visit);
    }
    return;
  }
  // Fallback: no `$$` present (e.g. a node with no child elements at all, or
  // a subtree built by hand rather than parsed) — iterate grouped-by-tag
  // arrays instead. This loses cross-tag interleave order but still visits
  // every node, which is fine wherever exact ordering isn't required.
  for (const key of Object.keys(node)) {
    if (key === '$' || key === '_' || key === '$$' || key === '#name') continue;
    const val = node[key];
    if (!Array.isArray(val)) continue;
    for (const child of val) {
      if (!child || typeof child !== 'object') continue;
      const descend = visit(child, key);
      if (descend !== false) walk(child, visit);
    }
  }
}

/**
 * Find every PlantHierarchyFolder node with Type="EquipmentPhase", anywhere in
 * the tree, regardless of nesting depth (different PCS7 exports nest the
 * Templates/library structure differently, so we don't assume a fixed path).
 * Returns [{ node, path }] where `path` is the breadcrumb of ancestor folder
 * names (from outermost to innermost, not including the phase itself).
 */
function findEquipmentPhases(document, pathStack = [], results = []) {
  walk(document, (node, tagName) => {
    if (tagName !== 'PlantHierarchyFolder') return;

    if (attr(node, 'Type') === 'EquipmentPhase') {
      results.push({ node, path: [...pathStack] });
      return false; // don't descend into nested folders inside a phase for discovery
    }

    // Plain folder: recurse into it with an extended breadcrumb, but tell the
    // outer walk not to also descend generically (we handle it explicitly).
    pathStack.push(attr(node, 'Name'));
    findEquipmentPhases(node, pathStack, results);
    pathStack.pop();
    return false;
  });

  return results;
}

/**
 * xml2js's preserveChildrenOrder + explicitChildren output keeps every child
 * twice: once in the true-document-order `$$` array, and again grouped by
 * tag name (e.g. node.PlantHierarchyFolder). Nothing in this codebase reads
 * the grouped-by-tag arrays — walk()/childText() only ever use `$$` and
 * AttributeList's direct string children — so persisting the raw parsed tree
 * as-is roughly doubles its size at every nesting level and made
 * JSON.stringify take minutes instead of milliseconds on a real ~500KB PCS7
 * export. slimNode() drops the redundant grouped arrays, keeping only
 * `#name` / `$` (attrs) / `_` (text) / `$$` (ordered children, themselves
 * slimmed) — this is the shape actually persisted to sfc_imports.raw_tree
 * and sfc_equipment_phases.phase_json.
 */
function slimNode(node) {
  if (node === null || typeof node !== 'object') return node;

  const out = {};
  if (node['#name'] !== undefined) out['#name'] = node['#name'];
  if (node.$) out.$ = node.$;
  if (typeof node._ === 'string') out._ = node._;
  if (Array.isArray(node.$$)) out.$$ = node.$$.map(slimNode);
  return out;
}

module.exports = {
  PARSE_OPTS,
  attr,
  childText,
  firstChild,
  allChildren,
  textOf,
  parseSimaticMLBuffer,
  walk,
  findEquipmentPhases,
  slimNode,
};
