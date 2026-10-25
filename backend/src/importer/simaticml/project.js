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

  const contacts = projectBlockContacts(phaseNode);
  if (contacts.length) {
    folders.push({ type: 'BlockContacts', displayName: 'Block contacts', kind: 'blockContacts', parameters: contacts });
  }

  return { folders };
}

/**
 * Block contacts: each EquipmentModuleAssignment's Role (e.g. EMT_AGIT) paired
 * with the EquipmentModule it points to. Links resolve by ID only —
 * AssignedEquipmentModule TargetID="#<id>" (leading "#" stripped) against the
 * ID of a PlantHierarchyFolder[Type=EquipmentModule] — never by name.
 * BasicRequirement assignments are type-constraint declarations, not mappings.
 */
function resolveBlockContacts(phaseNode) {
  const moduleNameById = new Map();
  for (const folder of findAll(phaseNode, 'PlantHierarchyFolder')) {
    if (attr(folder, 'Type') === 'EquipmentModule') moduleNameById.set(attr(folder, 'ID'), attr(folder, 'Name'));
  }

  const contacts = [];
  for (const ema of findAll(phaseNode, 'EquipmentModuleAssignment')) {
    const al = firstChild(ema, 'AttributeList');
    if (textOf(al, 'BasicRequirement') === 'true') continue;
    const role = textOf(al, 'Role');
    if (!role) continue;

    const links = allChildren(firstChild(ema, 'LinkList'), 'AssignedEquipmentModule');
    const moduleId = links.length ? attr(links[0], 'TargetID').replace(/^#/, '') : '';
    contacts.push({ role, moduleId, moduleName: (moduleId && moduleNameById.get(moduleId)) || '' });
  }
  return contacts;
}

function projectBlockContacts(phaseNode) {
  return resolveBlockContacts(phaseNode).map(c => ({ name: c.role, type: c.moduleName }));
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

/**
 * Find the one block in a flat block netlist whose own VarOutput is never
 * referenced as another block's link target (nothing "downstream" consumes
 * it) — the root of the reconstructed display tree. Shared by
 * projectAction() and projectTransitionCondition(), which both resolve an
 * EphEmAction/EphEmCondition's flat ObjectList into the same nested-tree
 * shape via buildActionGraph()/projectBlockNode().
 */
function findRootBlock(blocks) {
  const referencedOutputIds = new Set();
  for (const block of blocks) {
    for (const cv of blockControlVariables(block)) {
      const linkList = firstChild(cv, 'LinkList');
      const ic = linkList ? firstChild(linkList, 'InterconnectionSource') : null;
      if (ic) referencedOutputIds.add(attr(ic, 'TargetID').replace(/^#/, ''));
    }
  }
  // Multiple unreferenced blocks (not observed in samples, but XML can't
  // guarantee exactly one) fall back to the first block in document order.
  return blocks.find(b => {
    const out = blockControlVariables(b).find(cv => attr(cv, 'Type') === 'VarOutput');
    return out && !referencedOutputIds.has(attr(out, 'ID'));
  }) || blocks[0];
}

function projectAction(actionNode) {
  const { blocks, blocksByOutputId } = buildActionGraph(actionNode);
  if (!blocks.length) {
    return { name: attr(actionNode, 'Name'), tree: null };
  }
  return {
    name: attr(actionNode, 'Name'),
    tree: projectBlockNode(findRootBlock(blocks), blocksByOutputId),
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
 * Project a transition's EphEmCondition into the same { name, tree } shape
 * projectAction() produces for step actions, reusing the action-graph block
 * resolution (buildActionGraph/projectBlockNode) — a condition's ObjectList
 * is structurally identical to an action's: PlantHierarchyFolder[Type=
 * ControlModule] logic blocks (AND, EQ, ...) with ControlVariable children
 * carrying DataType/BlockVariableReference, optionally wired to nested
 * blocks via LinkList/InterconnectionSource (confirmed against real samples,
 * e.g. T01010's "AND(IN1=EMT_MODE_AGIT_Q, IN2=EMT_AGIT_FbkOkCM)").
 *
 * This lets the frontend render conditions with the exact same
 * Condition / Data type / Interconnection tree-table used for actions,
 * matching PCS7's own "Condition (technological)" dialog — previously a
 * separate, much cruder tag/attribute dump (ConditionTree) was used instead,
 * which didn't match that dialog's layout at all.
 */
function projectTransitionCondition(transitionNode) {
  const objectList = firstChild(transitionNode, 'ObjectList');
  const conditionNode = objectList ? firstChild(objectList, 'EphEmCondition') : null;
  if (!conditionNode) return null;

  const { blocks, blocksByOutputId } = buildActionGraph(conditionNode);
  if (!blocks.length) {
    return { name: attr(conditionNode, 'Name'), tree: null };
  }
  return {
    name: attr(conditionNode, 'Name'),
    tree: projectBlockNode(findRootBlock(blocks), blocksByOutputId),
  };
}

/**
 * Build a step's own EphEmJump, if it has one. A jump sits inside the
 * jumping step's own ObjectList as a sibling of that step's EphEmActions
 * (confirmed against a real sample, LIB_AGIT-1.XML's "JUMPStep") — not as a
 * chain-level sibling and not wrapped in EphEmSequenceSelection. Its target
 * is a same-document ID reference (LinkList > TargetStep@TargetID) whose
 * contents are a denormalized "context object" stub: a miniature copy of the
 * target's ancestor EphEmSequenceChain wrapping just the target EphEmStep,
 * both flagged ContextObject="true" — read as display metadata only, never
 * projected as real chain content.
 */
function projectJump(jumpNode) {
  const linkList = firstChild(jumpNode, 'LinkList');
  const targetStep = linkList ? firstChild(linkList, 'TargetStep') : null;
  const targetChain = targetStep ? firstChild(targetStep, 'EphEmSequenceChain') : null;
  const targetChainObjectList = targetChain ? firstChild(targetChain, 'ObjectList') : null;
  const targetStepNode = targetChainObjectList ? firstChild(targetChainObjectList, 'EphEmStep') : null;
  const objectList = firstChild(jumpNode, 'ObjectList');
  const transitionNode = objectList ? firstChild(objectList, 'EphEmTransition') : null;
  if (!targetStepNode || !transitionNode) return null;

  return {
    transition: buildTransitionItem(transitionNode),
    targetChainName: attr(targetChain, 'Name'),
    targetStepName: attr(targetStepNode, 'Name'),
    targetStepId: attr(targetStepNode, 'ID'),
  };
}

function buildStepItem(stepNode) {
  const al = firstChild(stepNode, 'AttributeList');
  const isStart = textOf(al, 'StartStep') === 'true';
  const isEnd = textOf(al, 'EndStep') === 'true';
  const stepObjectList = firstChild(stepNode, 'ObjectList');
  const jumpNode = firstChild(stepObjectList, 'EphEmJump');
  return {
    type: 'step',
    id: attr(stepNode, 'ID'),
    name: attr(stepNode, 'Name'),
    kind: isStart ? 'start' : (isEnd ? 'end' : 'normal'),
    comment: textOf(al, 'Comment'),
    actions: projectStepActions(stepNode),
    jump: jumpNode ? projectJump(jumpNode) : null,
  };
}

function buildTransitionItem(transitionNode) {
  const al = firstChild(transitionNode, 'AttributeList');
  return {
    type: 'transition',
    id: attr(transitionNode, 'ID'),
    name: attr(transitionNode, 'Name'),
    comment: textOf(al, 'Comment'),
    condition: projectTransitionCondition(transitionNode),
  };
}

/**
 * Walk one ObjectList (`$$`, true document order) into a recursive sequence
 * array. A "sequence" item is one of: step, transition, selection (alternate
 * branch), simultaneous (parallel branch), loop, or unknown (unrecognized
 * construct, rendered as a fallback placeholder rather than dropped).
 *
 * Confirmed against real samples (LIB_AGIT-1.XML / LIB_AGIT.XML / TestLib.XML):
 * - EphEmSequenceSelection's children are EphEmTransitionSequence (each
 *   starting with its branch's entry transition, then a normal chain).
 * - EphEmSimultaneousSequences' entry/exit transitions are its own siblings
 *   in the SAME ObjectList (one shared transition immediately before, one
 *   immediately after) — not descendants — so this needs one-pass
 *   lookahead/lookbehind rather than pure per-child dispatch.
 * - EphEmLoop always wraps exactly one EphEmStepSequence whose own ObjectList
 *   ends with exactly one trailing EphEmTransition; there is no explicit
 *   back-edge anywhere in the schema (verified: no LinkList/TargetStep near
 *   any EphEmLoop instance in the corpus) — the loop-back to the body's first
 *   step is a rendering convention, not parsed data.
 */
function walkContainer(objectListNode) {
  const sequence = [];
  const children = objectListNode?.$$ || [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const tag = child['#name'];

    if (tag === 'EphEmStep') {
      sequence.push(buildStepItem(child));
    } else if (tag === 'EphEmTransition') {
      sequence.push(buildTransitionItem(child));
    } else if (tag === 'EphEmSequenceSelection') {
      const childObjectList = firstChild(child, 'ObjectList');
      const branches = allChildren(childObjectList, 'EphEmTransitionSequence').map(branchNode => {
        const branchObjectList = firstChild(branchNode, 'ObjectList');
        const branchChildren = branchObjectList?.$$ || [];
        const [entryTransitionNode, ...rest] = branchChildren;
        return {
          entryTransition: entryTransitionNode && entryTransitionNode['#name'] === 'EphEmTransition'
            ? buildTransitionItem(entryTransitionNode) : null,
          sequence: walkContainer({ $$: rest }),
        };
      });
      sequence.push({ type: 'selection', id: attr(child, 'ID'), branches });
    } else if (tag === 'EphEmSimultaneousSequences') {
      // Shared entry transition: the item just pushed into this same
      // sequence (pop it back out and re-attach to this node instead).
      const entryTransition = sequence.length && sequence[sequence.length - 1].type === 'transition'
        ? sequence.pop() : null;
      // Shared exit transition: peek forward at the next sibling; consume it
      // so the outer loop doesn't also emit it as a standalone transition.
      const nextChild = children[i + 1];
      const exitTransition = nextChild && nextChild['#name'] === 'EphEmTransition'
        ? buildTransitionItem(nextChild) : null;
      if (exitTransition) i++;

      const childObjectList = firstChild(child, 'ObjectList');
      const branches = allChildren(childObjectList, 'EphEmStepSequence')
        .map(seq => walkContainer(firstChild(seq, 'ObjectList')));
      sequence.push({ type: 'simultaneous', id: attr(child, 'ID'), entryTransition, exitTransition, branches });
    } else if (tag === 'EphEmLoop') {
      const loopObjectList = firstChild(child, 'ObjectList');
      const stepSequenceNode = firstChild(loopObjectList, 'EphEmStepSequence');
      const stepSequenceObjectList = firstChild(stepSequenceNode, 'ObjectList');
      const body = walkContainer(stepSequenceObjectList);
      // The loop's own ObjectList ends with exactly one trailing transition,
      // a sibling of the EphEmStepSequence (not inside it).
      const loopChildren = loopObjectList?.$$ || [];
      const loopTransitionNode = loopChildren.find(c => c['#name'] === 'EphEmTransition');
      sequence.push({
        type: 'loop',
        id: attr(child, 'ID'),
        body,
        loopTransition: loopTransitionNode ? buildTransitionItem(loopTransitionNode) : null,
      });
    } else if (tag === 'EphEmActions' || tag === 'EphEmStartCondition') {
      // Chain-level metadata siblings, not flow content: EphEmActions here is
      // the TechnologicalPreActions container (already extracted separately
      // in projectChain()), and EphEmStartCondition is an empty chain-level
      // marker — neither belongs in the step/transition sequence.
    } else {
      sequence.push({ type: 'unknown', tagName: tag, rawSummary: attr(child, 'Name') || tag });
    }
  }

  return sequence;
}

function projectChain(chainNode) {
  // Pre-actions (EphEmActions[Type=TechnologicalPreActions]) sit once at the
  // chain level. Exposed separately for the Sequencer Properties view — no
  // longer merged into every step's own action list (see step-actions note
  // in projectStepActions()'s caller, buildStepItem()).
  const chainObjectList = firstChild(chainNode, 'ObjectList');
  const preActionContainers = allChildren(chainObjectList, 'EphEmActions')
    .filter(c => attr(c, 'Type') === 'TechnologicalPreActions');
  const preActions = [];
  for (const container of preActionContainers) {
    const containerObjectList = firstChild(container, 'ObjectList');
    preActions.push(...allChildren(containerObjectList, 'EphEmAction').map(projectAction));
  }

  return {
    chainName: attr(chainNode, 'Name'),
    priority: textOf(firstChild(chainNode, 'AttributeList'), 'Priority'),
    sequence: walkContainer(chainObjectList),
    actions: preActions,
  };
}

/**
 * Derive the SFC read model for a phase: one entry per EphEmSequenceChain
 * found (a phase commonly has several chains, e.g. RUN / Idle / CIP).
 */
function projectSfc(phaseBlob) {
  const phaseNode = phaseBlob.node;
  // A jump's target is embedded as a denormalized "context object" stub —
  // LinkList > TargetStep > EphEmSequenceChain[ContextObject=true] wrapping
  // just the target EphEmStep (see projectJump()) — display metadata about
  // the jump's destination, not a second real chain. Excluding
  // ContextObject chains here mirrors the same filter already applied to
  // EphEmParameterFolder/EphEmParameter in projectParameters() above.
  const chainNodes = findAll(phaseNode, 'EphEmSequenceChain')
    .filter(c => attr(c, 'ContextObject') !== 'true');
  return { chains: chainNodes.map(projectChain) };
}

module.exports = { FOLDER_DISPLAY_NAMES, projectParameters, projectSfc, resolveBlockContacts };
