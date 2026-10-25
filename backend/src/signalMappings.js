// src/signalMappings.js — Signal-to-Instance mapping (standalone module)
//
// Attaches hardware signal tags to block ControlVariables of an instance.
// This layer is purely additive: it stores mappings in the `signal_mappings`
// table and exposes helpers that the export engine uses to *inject* the
// <SignalName>/<VariableType>Signal markup during XML generation. No existing
// table, import, or PCS7 instance-generation logic depends on it.
'use strict';

// ── Datatype compatibility ────────────────────────────────────────────────────
// Maps a hardware signal type (DI/DO/AI/AO + a few aliases) to the PCS7 variable
// datatypes it can legitimately drive. Used to *warn* on mismatches — never to
// block an assignment (per product decision: warn but allow).
const DTYPE_COMPAT = {
  DI: ['Bool'],
  DO: ['Bool'],
  BI: ['Bool'],
  BO: ['Bool'],
  AI: ['Real', 'Word', 'Int', 'Integer', 'DoubleInt', 'DoubleWord', 'DWord'],
  AO: ['Real', 'Word', 'Int', 'Integer', 'DoubleInt', 'DoubleWord', 'DWord'],
};

// Validate a signal type against a variable datatype.
// Returns { ok: boolean, reason?: string }. Unknown types pass (ok:true) so we
// never block on data we don't understand.
function validateDatatype(signalType, varDtype) {
  if (!signalType || !varDtype) return { ok: true };
  const allowed = DTYPE_COMPAT[String(signalType).toUpperCase()];
  if (!allowed) return { ok: true };
  const ok = allowed.some(d => d.toLowerCase() === String(varDtype).toLowerCase());
  return ok
    ? { ok: true }
    : { ok: false, reason: `Signal type ${signalType} is not compatible with datatype ${varDtype}` };
}

// ── Latest HW import for a project ────────────────────────────────────────────
// The signal pool is drawn from the project's most recent hw_import.
async function latestHwImportId(db, projectId) {
  const row = await db.prepare(
    `SELECT id FROM hw_imports WHERE project_id = ? ORDER BY id DESC LIMIT 1`
  ).get(projectId);
  return row ? row.id : null;
}

// ── Load mappings for export ──────────────────────────────────────────────────
// Returns a lookup keyed for O(1) access during emit:
//   { [instanceName]: { "<block>.<var>": { tag, varDtype, signalType, ioAddress, comment } } }
// Joins hw_signals via hw_signal_id so IOTag generation gets the hardware address.
// Derives varDtype from: signal_mappings.var_dtype → hw_module_templates.default_datatype → null
async function loadMappingsForProject(db, projectId) {
  const { hwSignalToAddr, resolveHwIdentifier } = require('./connections');
  const { findTemplate } = require('./services/hwAddressEngine');
  const { loadSlotAddressBasesByImport, baseForSignalIn } = require('./services/slotAddressMap');
  const { normalizeChannelGroups, channelAddressParts } = require('./services/channelGroups');
  const rows = await db.prepare(
    `SELECT sm.instance_name, sm.block_name, sm.var_name, sm.signal_tag, sm.var_dtype,
            sm.signal_type, hw.station_address, hw.slot, hw.subslot_no, hw.channel, hw.description,
            hw.module_order_no AS hw_module_order_no, hw.signal_type AS hw_signal_type,
            hw.hw_import_id,
            COALESCE(ss.child_order_no, hw.pa_profile) AS pa_profile
     FROM signal_mappings sm
     LEFT JOIN hw_signals hw ON sm.hw_signal_id = hw.id
     LEFT JOIN hw_slot_subslots ss
       ON ss.hw_import_id    = hw.hw_import_id
      AND ss.station_address = hw.station_address
      AND ss.slot            = hw.slot
      AND ss.subslot_no IS NOT DISTINCT FROM hw.subslot_no
     WHERE sm.project_id = ?`
  ).all(projectId);
  // Card catalogue for identifier resolution (same source as CFG generation), so an
  // output pin yields "Q"/"QW" instead of the input default "I".
  const templateRows = await db.prepare('SELECT order_no, signal_type, in_identifier, out_identifier, default_datatype, channel_groups FROM hw_module_templates').all();
  const templateMap = new Map(templateRows.map(t => [t.order_no, t]));
  // Per-import base addresses — keyed by importId to avoid collisions across controllers
  const basesByImport = await loadSlotAddressBasesByImport(db, projectId);
  const out = {};
  for (const r of rows) {
    // Hardware signal_type is authoritative for direction; fall back to the mapping's.
    const sigType = r.hw_signal_type || r.signal_type;
    // pa_profile (hw_slot_subslots.child_order_no) is the resolved catalogue profile —
    // takes priority over hw_module_order_no, which for a PA slot is only the generic
    // GSD device path and doesn't carry the profile's own in_identifier/default_datatype.
    const identOrderNo = r.pa_profile || r.hw_module_order_no;
    const identTpl = findTemplate(templateMap, identOrderNo);
    const isOut   = sigType && /^(AO|DO|Q|BO)$/i.test(sigType);
    const ioAddress = (r.station_address != null && r.slot != null && r.channel != null)
      ? hwSignalToAddr(r.station_address, r.slot, r.channel, sigType,
          resolveHwIdentifier(templateMap, identOrderNo, sigType),
          baseForSignalIn(basesByImport, r.hw_import_id, r.station_address, r.slot, isOut, r.subslot_no),
          identTpl)
      : null;
    // IOTag datatype is a property of the physical hardware channel, not of
    // whichever CM block pin the signal happens to be mapped to — sm.var_dtype
    // (the block pin's own PLC datatype, saved by SignalMappingModal for the
    // mismatch-warning display) must never be used here. Resolve the real
    // per-channel datatype from the catalogue's channel_groups first (same
    // source cfgGenerator.js's SYMBOL/ADDRESS math trusts), then the module's
    // flat default_datatype; 'Mixed' is a legacy-migration placeholder, not a
    // real datatype, so it's treated as unresolved.
    const cg = normalizeChannelGroups(identTpl);
    const dirGroups = isOut ? cg.output : cg.input;
    const groupParts = r.channel != null ? channelAddressParts(dirGroups, sigType, Number(r.channel)) : null;
    const groupDtype = (groupParts && groupParts.datatype !== 'Mixed') ? groupParts.datatype : null;
    const varDtype = groupDtype || identTpl?.default_datatype || null;
    (out[r.instance_name] ||= {})[`${r.block_name}.${r.var_name}`] = {
      tag:        r.signal_tag,
      varDtype,
      signalType: r.signal_type,
      ioAddress,
      comment:    r.description || null,
    };
  }
  return out;
}

module.exports = {
  DTYPE_COMPAT,
  validateDatatype,
  latestHwImportId,
  loadMappingsForProject,
};
