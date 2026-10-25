// templates/builders.js — Shared building blocks for EPH template generators:
// ID allocation in the library's existing style, slim-node constructors (the
// same `{ '#name', $, _, $$ }` shape parser.js/slimNode() persist, so output
// serialises through serializer.js unchanged), and a small netlist helper that
// wires Command/Status/gate blocks together the way PCS7 action and condition
// ObjectLists do.
'use strict';

class TemplateError extends Error {
  constructor(message, code = 'TEMPLATE_ERROR') {
    super(message);
    this.name = 'TemplateError';
    this.code = code;
  }
}

class TemplateConflictError extends TemplateError {
  constructor(conflicts) {
    super('The phase already contains position texts or populated sequences.', 'TEMPLATE_CONFLICT');
    this.name = 'TemplateConflictError';
    this.conflicts = conflicts;
  }
}

// Object type codes observed in the reference library IDs.
const TYPE = {
  step: '001D', transition: '0018', chain: '0056', startCondition: '0055',
  action: '0008', actions: '0011', condition: '0001', parameter: '0059',
  block: '006D', variable: '006E',
};

// ── IDs ─────────────────────────────────────────────────────────────────────
// Sequencing-level objects:  ESIT_<phase prefix>_000F<type 4 hex><8 hex>
// Block / variable objects:  DT0010<type 4 hex><8 hex>
// AppId value (both kinds):  DT0000<type 4 hex><8 hex>
function createIdAllocator({ usedIds = [], esitPrefix, rng = Math.random }) {
  const used = new Set(usedIds);
  const digit = (n) => Math.floor(rng() * n);
  const hex8 = () => {
    let s = '2345678'[digit(7)];
    for (let i = 0; i < 7; i++) s += '0123456789ABCDEF'[digit(16)];
    return s;
  };
  const appIdOf = (id) => 'DT0000' + id.slice(-12);

  function alloc(make, typeCode) {
    for (;;) {
      const id = make(typeCode + hex8());
      if (!used.has(id) && !used.has(appIdOf(id))) {
        used.add(id);
        used.add(appIdOf(id));
        return id;
      }
    }
  }
  return {
    esit: (typeCode) => alloc((tail) => `${esitPrefix}_000F${tail}`, typeCode),
    dt: (typeCode) => alloc((tail) => `DT0010${tail}`, typeCode),
    appId: appIdOf,
  };
}

// ── Slim nodes ──────────────────────────────────────────────────────────────
function el(name, attrs, children) {
  const node = { '#name': name };
  if (attrs) node.$ = attrs;
  if (children && children.length) node.$$ = children;
  return node;
}

function leaf(name, value) {
  return value === '' || value == null ? { '#name': name } : { '#name': name, _: String(value) };
}

// The library writes AttributeList children alphabetically.
function attrList(obj) {
  return el('AttributeList', null, Object.keys(obj).sort().map((k) => leaf(k, obj[k])));
}

const appIdNode = (ids, id) => el('AppId', { AppName: 'SIMATIC', Value: ids.appId(id) });

// Case-insensitive, number-aware ordering used for blocks and variables
// ("EQ" < "EQ(1)" < "EQ(2)", "OUT" < "STATEMENT1", "SetEMAbort" < "STATEMENT_LIST").
const byNaturalName = (a, b) =>
  a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });

// ── Netlists ────────────────────────────────────────────────────────────────
// One Net per EphEmAction / EphEmCondition. Blocks are created in the order
// that yields PCS7's own "(1)", "(2)" name suffixes, linked by output
// ControlVariable ID, and emitted alphabetically by block name.
class Net {
  constructor(ids) {
    this.ids = ids;
    this.blocks = [];
    this.nameCounts = new Map();
  }

  uniqueName(base) {
    const count = this.nameCounts.get(base) || 0;
    this.nameCounts.set(base, count + 1);
    return count === 0 ? base : `${base}(${count})`;
  }

  _variable(def) {
    return { id: this.ids.dt(TYPE.variable), ...def };
  }

  _block(tag, nameBase, headAttrs, listAttrs, outDataType, inputs) {
    const block = {
      tag, headAttrs, listAttrs,
      name: this.uniqueName(nameBase),
      id: this.ids.dt(TYPE.block),
      out: this._variable({ name: 'OUT', type: 'VarOutput', dataType: outDataType, attrs: {} }),
      inputs: [],
    };
    block.addInput = (def) => { block.inputs.push(this._variable({ type: 'VarInput', attrs: {}, ...def })); return block; };
    inputs.forEach(block.addInput);
    block.outId = block.out.id;
    this.blocks.push(block);
    return block;
  }

  command(commandType, { role, inputs = [], result = false } = {}) {
    const block = this._block('Command', commandType, {}, { CommandType: commandType, ...(role ? { Role: role } : {}) }, 'Void', inputs);
    if (result) block.out.attrs.Result = 'true';
    return block;
  }

  status(statusType, role) {
    return this._block('Status', statusType, {}, { Role: role, StatusType: statusType }, 'Bool', []);
  }

  gate(standardType, inputs, outDataType = 'Bool') {
    return this._block('PlantHierarchyFolder', standardType, { Type: 'ControlModule' },
      { ProcessTagType: standardType, StandardType: standardType }, outDataType, inputs);
  }

  markRoot(block) {
    block.out.attrs.Result = 'true';
    return block;
  }

  nodes() {
    const variableNode = (v) => el('ControlVariable', { Name: v.name, Type: v.type, ID: v.id }, [
      attrList({ DataType: v.dataType, VariableType: 'Parameter', ...v.attrs }),
      ...(v.linkTo ? [el('LinkList', null, [el('InterconnectionSource', { TargetID: '#' + v.linkTo })])] : []),
    ]);
    return [...this.blocks]
      .sort((a, b) => byNaturalName(a.name, b.name))
      .map((b) => {
        const vars = [b.out, ...b.inputs].sort((x, y) => byNaturalName(x.name, y.name));
        return el(b.tag, { Name: b.name, ...b.headAttrs, ID: b.id }, [
          appIdNode(this.ids, b.id),
          attrList(b.listAttrs),
          el('ObjectList', null, vars.map(variableNode)),
        ]);
      });
  }
}

// ── Sequencing elements ─────────────────────────────────────────────────────
const VERSION = 'V1.0';

function actionNode(ids, name, net) {
  const id = ids.esit(TYPE.action);
  return el('EphEmAction', { Name: name, ID: id, Version: VERSION }, [
    appIdNode(ids, id), el('ObjectList', null, net.nodes()),
  ]);
}

function actionsContainerNode(ids, type, actions) {
  return el('EphEmActions', { Type: type, ID: ids.esit(TYPE.actions), Version: VERSION }, [
    el('ObjectList', null, actions),
  ]);
}

function conditionNode(ids, name, net) {
  return el('EphEmCondition', { Name: name, ID: ids.esit(TYPE.condition), Version: VERSION }, [
    el('ObjectList', null, net.nodes()),
  ]);
}

function stepNode(ids, { name, kind = 'normal', comment = '', minTime = null, actions = [] }) {
  const id = ids.esit(TYPE.step);
  const al = { Comment: kind === 'normal' ? comment : '', Confirmation: 'false', OSComment: kind === 'normal' ? comment : '' };
  if (kind === 'start') al.StartStep = 'true';
  if (kind === 'end') al.EndStep = 'true';
  if (kind === 'normal' && minTime) al.MinTime = minTime;
  return el('EphEmStep', { Name: name, ID: id, Version: VERSION }, [
    appIdNode(ids, id), attrList(al),
    ...(actions.length ? [el('ObjectList', null, [actionsContainerNode(ids, 'TechnologicalActions', actions)])] : []),
  ]);
}

function transitionNode(ids, name, condition = null) {
  const id = ids.esit(TYPE.transition);
  return el('EphEmTransition', { Name: name, ID: id, Version: VERSION }, [
    appIdNode(ids, id), attrList({ Comment: '' }),
    ...(condition ? [el('ObjectList', null, [condition])] : []),
  ]);
}

function startConditionNode(ids) {
  return el('EphEmStartCondition', { ID: ids.esit(TYPE.startCondition), Version: VERSION });
}

function chainNode(ids, name, objectList) {
  const id = ids.esit(TYPE.chain);
  return el('EphEmSequenceChain', { Name: name, ID: id, Version: VERSION }, [
    appIdNode(ids, id), attrList({ Comment: '', Priority: '1' }), objectList,
  ]);
}

function positionTextNode(ids, name, number, text) {
  const id = ids.esit(TYPE.parameter);
  return el('EphEmParameter', { Name: name, Type: 'PositionText', ID: id, Version: VERSION }, [
    appIdNode(ids, id), attrList({ Number: String(number), Text: text }),
  ]);
}

function controlValueNode(ids, name, dataType) {
  const id = ids.esit(TYPE.parameter);
  return el('EphEmParameter', { Name: name, Type: 'ControlValue', ID: id, Version: VERSION }, [
    appIdNode(ids, id), attrList({ Comment: '', DataType: dataType }),
  ]);
}

module.exports = {
  TemplateError, TemplateConflictError, TYPE,
  createIdAllocator, el, leaf, attrList, byNaturalName, Net,
  actionNode, actionsContainerNode, conditionNode, stepNode, transitionNode,
  startConditionNode, chainNode, positionTextNode, controlValueNode,
};
