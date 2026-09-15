// importer/simaticml/project.js — Read-model "projector": derive the UI shapes
// (parameter catalog, SFC chain) from a stored phase JSON blob. Pure functions,
// no DB access — called on demand so the stored phase_json stays the single
// source of truth (see store.js).
//
// Operates exclusively on the `$$` (true document order) shape: phase_json is
// always slimNode()'d before storage (see store.js), which strips the
// grouped-by-tag-name arrays xml2js normally also produces — so every lookup
// here goes through firstChild()/allChildren()/textOf(), never `node.Tag[0]`.
'use strict';
const { attr, firstChild, allChildren, textOf, walk } = require('./parser');

const FOLDER_DISPLAY_NAMES = {
  ControlStrategies: 'Control strategies',
  Setpoints: 'Setpoints',
  ProcessValues: 'Process values',
  ControlValues: 'Control values',
  Parameters: 'Parameter',
  BitMemories: 'Bit memory',
  Timers: 'Timers',
  NoteTexts: 'Note texts',
  PositionTexts: 'Position texts',
};
const FOLDER_ORDER = Object.keys(FOLDER_DISPLAY_NAMES);

function findAll(node, tagName) {
  const results = [];
  walk(node, (child, tag) => {
    if (tag === tagName) results.push(child);
  });
  return results;
}

/**
 * Build one parameter row from an EphEmParameter node's own AttributeList.
 * Top-level "context" grouping objects (e.g. per-mode setpoints nested under a
 * ControlStrategy's AssignedSetpoint/Characteristics) are intentionally not
 * descended into here — Milestone 1's catalog view is a flat grid.
 */
function projectParameterRow(paramNode) {
  const al = firstChild(paramNode, 'AttributeList');
  return {
    name: attr(paramNode, 'Name'),
    displayName: textOf(al, 'DisplayName') || attr(paramNode, 'Name'),
    number: textOf(al, 'Number'),
    default: textOf(al, 'Value') || textOf(al, 'Text'),
    comment: textOf(al, 'Comment'),
  };
}

/**
 * Derive the parameter-catalog read model for one phase: one folder entry per
 * EphEmParameterFolder type present, each with its flat list of top-level
 * (non-context-object) parameters.
 */
function projectParameters(phaseBlob) {
  const phaseNode = phaseBlob.node;
  const folderNodes = findAll(phaseNode, 'EphEmParameterFolder')
    .filter(f => attr(f, 'ContextObject') !== 'true');

  const byType = new Map();
  for (const folderNode of folderNodes) {
    const type = attr(folderNode, 'Type');
    if (!byType.has(type)) byType.set(type, []);
    const objectList = firstChild(folderNode, 'ObjectList');
    const paramNodes = allChildren(objectList, 'EphEmParameter')
      .filter(p => attr(p, 'ContextObject') !== 'true');
    byType.get(type).push(...paramNodes.map(projectParameterRow));
  }

  const folders = FOLDER_ORDER
    .filter(type => byType.has(type))
    .map(type => ({
      type,
      displayName: FOLDER_DISPLAY_NAMES[type],
      parameters: byType.get(type),
    }));

  // Any folder type not in the known display-name map still shows up, using
  // its raw Type as the label, rather than silently dropping data.
  for (const [type, parameters] of byType) {
    if (!FOLDER_DISPLAY_NAMES[type]) folders.push({ type, displayName: type, parameters });
  }

  return { folders };
}

// ── Action program resolution ──────────────────────────────────────────────
//
// An EphEmAction's ObjectList is NOT a single command — it's a flat netlist
// of "blocks": leaf Command nodes (e.g. SetBitP, EMAQAcquire), Status nodes
// (e.g. CompareNum — a named comparison/status readout, same shape as the
// Status blocks seen in transition condition trees), and logic/control
// PlantHierarchyFolder[Type=ControlModule] blocks (AND, EQ, IF_ELSE,
// STATEMENT_LIST, ...). Blocks wire to each other purely by ID: a block's
// VarInput ControlVariable may carry a LinkList > InterconnectionSource
// TargetID pointing at another block's VarOutput ControlVariable ID. There is
// no inherent nesting in the XML — PCS7's displayed tree (e.g.
// IF_ELSE > CONDITION > AND > IN1 > EQ > ...) is reconstructed by resolving
// those links recursively from a root block outward.
//
// The root is the one block in the action whose own VarOutput is never
// referenced as another block's link target (nothing "downstream" consumes
// it) — confirmed against real samples (EMTModeChange's IF_ELSE, EMT_Acquire's
// STATEMENT_LIST) to always be unique per action.

function isActionBlock(node) {
  const tag = node['#name'];
  return tag === 'Command' || tag === 'Status'
    || (tag === 'PlantHierarchyFolder' && attr(node, 'Type') === 'ControlModule');
}

function blockControlVariables(blockNode) {
  const objectList = firstChild(blockNode, 'ObjectList');
  return allChildren(objectList, 'ControlVariable');
}

/** Build { blocksByOutputId, blocks } for one action's flat block netlist. */
function buildActionGraph(actionNode) {
  const actionObjectList = firstChild(actionNode, 'ObjectList');
  const blocks = (actionObjectList?.$$ || []).filter(isActionBlock);
  const blocksByOutputId = new Map();
  for (const block of blocks) {
    for (const cv of blockControlVariables(block)) {
      if (attr(cv, 'Type') === 'VarOutput') blocksByOutputId.set(attr(cv, 'ID'), block);
    }
  }
  return { blocks, blocksByOutputId };
}

// PCS7 presents an IF_ELSE block's branches in logical reading order
// (CONDITION, then THEN, then ELSE) rather than the XML's own ControlVariable
// document order (CONDITION, ELSE, THEN alphabetically in observed samples).
const IF_ELSE_ROLE_ORDER = ['CONDITION', 'THEN', 'ELSE'];

/** One block's own display info: label, command/type, and its input rows. */
function projectBlockNode(blockNode, blocksByOutputId) {
  const isCommand = blockNode['#name'] === 'Command';
  const al = firstChild(blockNode, 'AttributeList');
  const commandType = textOf(al, 'CommandType');
  const role = textOf(al, 'Role');
  // PCS7 labels a leaf command as "<Role>.<CommandType>" (e.g. "EMT_AGIT.EMAQAcquire")
  // when the block carries a Role — logic/control blocks (AND, EQ, IF_ELSE, ...) have
  // none and just show their own block name.
  const label = isCommand ? (role ? `${role}.${commandType}` : commandType) : attr(blockNode, 'Name');
  const kind = isCommand ? commandType
    : (textOf(al, 'StandardType') || textOf(al, 'ProcessTagType') || textOf(al, 'StatusType'));

  const params = [];
  const children = [];
  for (const cv of blockControlVariables(blockNode)) {
    if (attr(cv, 'Type') === 'VarOutput') continue; // the block's own result — not a displayed row

    const cvAl = firstChild(cv, 'AttributeList');
    const linkList = firstChild(cv, 'LinkList');
    const targetId = linkList
      ? attr(firstChild(linkList, 'InterconnectionSource'), 'TargetID').replace(/^#/, '')
      : '';
    const sourceBlock = targetId ? blocksByOutputId.get(targetId) : null;

    if (sourceBlock) {
      // Wired to another block in this same action's netlist — recurse so
      // the tree matches PCS7's nested rendering (e.g. CONDITION > AND > IN1 > EQ).
      children.push({ role: attr(cv, 'Name'), ...projectBlockNode(sourceBlock, blocksByOutputId) });
    } else {
      params.push({
        name: attr(cv, 'Name'),
        dataType: textOf(cvAl, 'DataType'),
        // A leaf parameter's shown value: a literal Value, a BlockVariableReference
        // (a named signal from elsewhere in the phase, not resolved further),
        // an AssignedParameter label, or a dangling link target id as a fallback.
        interconnection: textOf(cvAl, 'Value') || textOf(cvAl, 'BlockVariableReference')
          || textOf(cvAl, 'AssignedParameter') || targetId,
      });
    }
  }

  if (kind === 'IF_ELSE') {
    children.sort((a, b) => IF_ELSE_ROLE_ORDER.indexOf(a.role) - IF_ELSE_ROLE_ORDER.indexOf(b.role));
  }

  return { label, kind, params, children };
}

function projectAction(actionNode) {
  const { blocks, blocksByOutputId } = buildActionGraph(actionNode);
  if (!blocks.length) {
    return { name: attr(actionNode, 'Name'), tree: null };
  }

  const referencedOutputIds = new Set();
  for (const block of blocks) {
    for (const cv of blockControlVariables(block)) {
      const linkList = firstChild(cv, 'LinkList');
      const ic = linkList ? firstChild(linkList, 'InterconnectionSource') : null;
      if (ic) referencedOutputIds.add(attr(ic, 'TargetID').replace(/^#/, ''));
    }
  }
  // The root block's own OUT is never consumed by a sibling block. Multiple
  // unreferenced blocks (not observed in samples, but XML can't guarantee
  // exactly one) fall back to the first block in document order.
  const root = blocks.find(b => {
    const out = blockControlVariables(b).find(cv => attr(cv, 'Type') === 'VarOutput');
    return out && !referencedOutputIds.has(attr(out, 'ID'));
  }) || blocks[0];

  return {
    name: attr(actionNode, 'Name'),
    tree: projectBlockNode(root, blocksByOutputId),
  };
}

function projectStepActions(stepNode) {
  const objectList = firstChild(stepNode, 'ObjectList');
  const actionsContainers = allChildren(objectList, 'EphEmActions');
  const actions = [];
  for (const container of actionsContainers) {
    const containerObjectList = firstChild(container, 'ObjectList');
    actions.push(...allChildren(containerObjectList, 'EphEmAction').map(projectAction));
  }
  return actions;
}

/**
 * Summarize a transition's condition tree recursively into a plain object
 * tree (tag name + own attrs + children), for read-only display in a side
 * panel — not meant to be re-parsed, just rendered.
 */
function projectConditionNode(node) {
  const tagName = node['#name'];
  const al = firstChild(node, 'AttributeList');
  const own = { tag: tagName, name: attr(node, 'Name') || undefined };
  if (al) {
    const attrs = {};
    for (const child of al.$$ || []) {
      const text = (child._ || '').trim();
      if (text) attrs[child['#name']] = text;
    }
    if (Object.keys(attrs).length) own.attributes = attrs;
  }
  const objectList = firstChild(node, 'ObjectList');
  if (objectList) {
    const children = (objectList.$$ || []).map(projectConditionNode);
    if (children.length) own.children = children;
  }
  return own;
}

function projectTransitionCondition(transitionNode) {
  const objectList = firstChild(transitionNode, 'ObjectList');
  const conditionNode = objectList ? firstChild(objectList, 'EphEmCondition') : null;
  if (!conditionNode) return null;
  return projectConditionNode(conditionNode);
}

/**
 * Flatten one EphEmSequenceChain's step/transition sequence, in document
 * order, into a single vertical list. Simultaneous-sequence / loop / selection
 * branches are flattened inline (first branch shown) for Milestone 1's
 * single-chain vertical view; each emitted node carries enough info
 * (`branchDepth`) to support a future branching layout without re-deriving.
 */
function projectChain(chainNode) {
  const nodes = [];

  // Pre-actions (EphEmActions[Type=TechnologicalPreActions]) sit once at the
  // chain level, not tied to any step by an explicit ID reference in the XML.
  // PCS7's per-step "Actions (technological)" Properties dialog nonetheless
  // shows them alongside that step's own actions (confirmed against a real
  // PCS7 export: S01010's dialog listed its own 2 actions plus the chain's
  // pre-action) — so every step's action list here includes them too.
  const chainObjectList = firstChild(chainNode, 'ObjectList');
  const preActionContainers = allChildren(chainObjectList, 'EphEmActions')
    .filter(c => attr(c, 'Type') === 'TechnologicalPreActions');
  const preActions = [];
  for (const container of preActionContainers) {
    const containerObjectList = firstChild(container, 'ObjectList');
    preActions.push(...allChildren(containerObjectList, 'EphEmAction').map(projectAction));
  }

  function emitStep(stepNode, branchDepth) {
    const al = firstChild(stepNode, 'AttributeList');
    const isStart = textOf(al, 'StartStep') === 'true';
    const isEnd = textOf(al, 'EndStep') === 'true';
    nodes.push({
      type: 'step',
      id: attr(stepNode, 'ID'),
      name: attr(stepNode, 'Name'),
      kind: isStart ? 'start' : (isEnd ? 'end' : 'normal'),
      comment: textOf(al, 'Comment'),
      actions: projectStepActions(stepNode),
      branchDepth,
    });
  }

  function emitTransition(transitionNode, branchDepth) {
    const al = firstChild(transitionNode, 'AttributeList');
    nodes.push({
      type: 'transition',
      id: attr(transitionNode, 'ID'),
      name: attr(transitionNode, 'Name'),
      comment: textOf(al, 'Comment'),
      condition: projectTransitionCondition(transitionNode),
      branchDepth,
    });
  }

  // Walks an ObjectList's `$$` (true document order) so Step/Transition/
  // SimultaneousSequences siblings interleave exactly as they appear in the
  // source file — xml2js's default per-tag-name grouping would silently put
  // all Steps before all Transitions regardless of actual order.
  function walkContainer(objectListNode, branchDepth) {
    for (const child of objectListNode?.$$ || []) {
      const tag = child['#name'];
      if (tag === 'EphEmStep') emitStep(child, branchDepth);
      else if (tag === 'EphEmTransition') emitTransition(child, branchDepth);
      else if (tag === 'EphEmSimultaneousSequences') {
        const childObjectList = firstChild(child, 'ObjectList');
        for (const seq of allChildren(childObjectList, 'EphEmStepSequence')) {
          walkContainer(firstChild(seq, 'ObjectList'), branchDepth + 1);
        }
      } else if (tag === 'EphEmLoop') {
        walkContainer(firstChild(child, 'ObjectList'), branchDepth + 1);
      } else if (tag === 'EphEmSequenceSelection') {
        const childObjectList = firstChild(child, 'ObjectList');
        for (const branch of allChildren(childObjectList, 'EphEmStepSequence')) {
          walkContainer(firstChild(branch, 'ObjectList'), branchDepth + 1);
        }
      }
    }
  }

  walkContainer(chainObjectList, 0);

  return {
    chainName: attr(chainNode, 'Name'),
    priority: textOf(firstChild(chainNode, 'AttributeList'), 'Priority'),
    nodes,
    // Exposed separately too, so the UI can offer a standalone "chain actions"
    // view — the same action objects are also merged into every step above.
    actions: preActions,
  };
}

/**
 * Derive the SFC read model for a phase: one entry per EphEmSequenceChain
 * found (a phase commonly has several chains, e.g. RUN / Idle / CIP).
 */
function projectSfc(phaseBlob) {
  const phaseNode = phaseBlob.node;
  const chainNodes = findAll(phaseNode, 'EphEmSequenceChain');
  return { chains: chainNodes.map(projectChain) };
}

module.exports = { FOLDER_DISPLAY_NAMES, projectParameters, projectSfc };
