// routes/compositeCmTypes.js — Composite CM Type CRUD
'use strict';
const express = require('express');
const { getDb } = require('../db');
const { recordAudit } = require('../services/auditLog');
const router = express.Router({ mergeParams: true });

// Tab location shown in the audit log — composites with is_matrix live under
// the "Mode Commands" tab in the Library UI; plain composites under "Composite CM Types".
function locationFor(isMatrix) {
  return isMatrix ? 'Library > Mode Commands' : 'Library > Composite CM Types';
}

// Labels a mode row for the audit description: prefers its name, falls back
// to "Mode <nr>" since mode_name is commonly left blank by users.
function modeLabel(mode) {
  const name = (mode.mode_name || '').trim();
  return name ? `Mode '${name}'` : `Mode ${mode.mode_nr}`;
}

// Builds a human-readable summary of what changed between the old and new
// matrix shape (columns/modes/cells) and member roles, since these are
// nested/set-like structures rather than flat scalar fields.
// Modes are matched by mode_nr (their stable identity in the UI), not
// mode_name — mode_name is frequently blank, which would otherwise collapse
// distinct mode rows onto each other.
function describeCompositeChanges(oldDetail, newMembers, newIsMatrix, newMatrixColumns, newMatrixModes) {
  const sentences = [];

  // Matrix columns (roles)
  if (newIsMatrix || oldDetail.is_matrix) {
    const oldCols = oldDetail.is_matrix ? oldDetail.matrixColumns : [];
    const newCols = newIsMatrix ? newMatrixColumns.map(c => (c || '').trim()).filter(Boolean) : [];
    const addedCols = newCols.filter(c => !oldCols.includes(c));
    const removedCols = oldCols.filter(c => !newCols.includes(c));
    if (addedCols.length) sentences.push(`Role(s) added: ${addedCols.join(', ')}`);
    if (removedCols.length) sentences.push(`Role(s) removed: ${removedCols.join(', ')}`);

    // Matrix modes — identity is mode_nr, since mode_name is often blank
    const oldModes = oldDetail.is_matrix ? oldDetail.matrixModes : [];
    const newModesArr = newIsMatrix ? newMatrixModes.map((m, i) => ({
      mode_nr: m.mode_nr ?? i, mode_name: m.mode_name ?? '', cells: m.cells || {},
    })) : [];
    const oldModeByNr = new Map(oldModes.map(m => [m.mode_nr, m]));
    const newModeByNr = new Map(newModesArr.map(m => [m.mode_nr, m]));

    for (const nm of newModesArr) {
      if (!oldModeByNr.has(nm.mode_nr)) sentences.push(`${modeLabel(nm)} added`);
    }
    for (const om of oldModes) {
      if (!newModeByNr.has(om.mode_nr)) sentences.push(`${modeLabel(om)} removed`);
    }

    // Cell value changes for modes present in both
    for (const nm of newModesArr) {
      const om = oldModeByNr.get(nm.mode_nr);
      if (!om) continue;
      const oldCells = om.cells || {};
      const newCells = nm.cells || {};
      const cols = new Set([...Object.keys(oldCells), ...Object.keys(newCells)]);
      for (const col of cols) {
        const ov = oldCells[col] ?? 0;
        const nv = newCells[col] ?? 0;
        if (String(ov) !== String(nv)) {
          sentences.push(`${modeLabel(nm)} / ${col} changed from ${ov} to ${nv}`);
        }
      }
    }
  }

  return sentences;
}

// ── GET /api/projects/:projectId/composite-cm-types ───────────────────────────
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const rows = await db.prepare(`
      SELECT c.id, c.name, c.description, c.created_at, c.is_matrix,
             COUNT(m.id) AS member_count
      FROM composite_cm_types c
      LEFT JOIN composite_cm_members m ON m.composite_id = c.id
      WHERE c.project_id = ?
      GROUP BY c.id
      ORDER BY c.name
    `).all(req.params.projectId);
    res.json(rows.map(r => ({ ...r, member_count: Number(r.member_count) })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/projects/:projectId/composite-cm-types/:id ───────────────────────
router.get('/:id', async (req, res) => {
  try {
    const db = getDb();
    const comp = await db.prepare('SELECT * FROM composite_cm_types WHERE id = ? AND project_id = ?').get(req.params.id, req.params.projectId);
    if (!comp) return res.status(404).json({ error: 'Not found' });
    let members = await db.prepare(
      'SELECT * FROM composite_cm_members WHERE composite_id = ? ORDER BY sort_order, id'
    ).all(req.params.id);
    members = members.map(m => ({
      ...m,
      roles: m.roles ? (typeof m.roles === 'string' ? JSON.parse(m.roles) : m.roles) : {},
    }));
    let connections = await db.prepare(
      'SELECT * FROM composite_cm_connections WHERE composite_id = ? ORDER BY sort_order, id'
    ).all(req.params.id);

    // Decode IO connection metadata from static_value JSON
    connections = connections.map(c => {
      if (c.conn_type === 'io_connection' && c.static_value) {
        try {
          const meta = JSON.parse(c.static_value);
          return { ...c, ...meta };
        } catch (e) {
          return c;
        }
      }
      if (c.conn_type === 'value' && c.static_value) {
        try {
          const meta = JSON.parse(c.static_value);
          if (meta && meta.mode === 'derived') {
            return { ...c, value_mode: 'derived', column: meta.column || '', prefix: meta.prefix || '', suffix: meta.suffix || '' };
          }
        } catch (e) {
          // plain static string — not JSON, fall through
        }
        return { ...c, value_mode: 'static' };
      }
      return c;
    });

    // Matrix data
    const matrixColumnRows = await db.prepare(
      'SELECT column_name FROM composite_matrix_columns WHERE composite_id = ? ORDER BY sort_order, id'
    ).all(req.params.id);
    const matrixColumns = matrixColumnRows.map(r => r.column_name);

    const modesRaw = await db.prepare(
      'SELECT * FROM composite_matrix_modes WHERE composite_id = ? ORDER BY sort_order, id'
    ).all(req.params.id);

    const matrixModes = [];
    for (const m of modesRaw) {
      const cells = await db.prepare(
        'SELECT column_name, value FROM composite_matrix_cells WHERE mode_id = ?'
      ).all(m.id);
      const cellMap = {};
      for (const c of cells) cellMap[c.column_name] = c.value;
      matrixModes.push({ id: m.id, mode_nr: m.mode_nr, mode_name: m.mode_name, sort_order: m.sort_order, cells: cellMap });
    }

    res.json({ ...comp, members, connections, matrixColumns, matrixModes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/projects/:projectId/composite-cm-types ──────────────────────────
// Body: { name, description, is_matrix, members, connections, matrixColumns, matrixModes }
router.post('/', async (req, res) => {
  try {
    const db = getDb();
    const { name, description, is_matrix, members = [], connections = [], matrixColumns = [], matrixModes = [] } = req.body || {};
    if (!name?.trim()) return res.status(400).json({ error: 'name is required' });

    const result = await db.transaction(async () => {
      const row = await db.prepare(
        'INSERT INTO composite_cm_types (project_id, name, description, is_matrix) VALUES (?, ?, ?, ?)'
      ).run(req.params.projectId, name.trim(), description?.trim() || '', !!is_matrix);
      const compId = row.lastInsertRowid;
      await _insertMembers(db, compId, members);
      await _insertConnections(db, compId, connections);
      if (is_matrix) {
        await _insertMatrixColumns(db, compId, matrixColumns);
        await _insertMatrixModes(db, compId, matrixModes);
      }

      await recordAudit(db, {
        projectId: req.params.projectId,
        entityType: 'CompositeCmType',
        entityId: compId,
        action: 'CREATE',
        description: `Composite CM type '${name.trim()}' created`,
        source: 'ui',
        location: locationFor(is_matrix),
        objectLabel: `Composite - ${name.trim()}`,
        contextCmType: name.trim(),
      });

      return compId;
    })();

    res.status(201).json({ id: result, name: name.trim() });
  } catch (err) {
    if (err.message?.toLowerCase().includes('unique') || err.code === '23505') return res.status(409).json({ error: `Name "${req.body?.name}" already exists` });
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /api/projects/:projectId/composite-cm-types/:id ───────────────────────
router.put('/:id', async (req, res) => {
  try {
    const db = getDb();
    const comp = await db.prepare('SELECT id, name, is_matrix FROM composite_cm_types WHERE id = ? AND project_id = ?').get(req.params.id, req.params.projectId);
    if (!comp) return res.status(404).json({ error: 'Not found' });

    const { name, description, is_matrix, members = [], connections = [], matrixColumns = [], matrixModes = [] } = req.body || {};
    if (!name?.trim()) return res.status(400).json({ error: 'name is required' });

    const oldDetail = await _loadCompositeDetail(db, comp);

    await db.transaction(async () => {
      await db.prepare('UPDATE composite_cm_types SET name=?, description=?, is_matrix=? WHERE id=?')
        .run(name.trim(), description?.trim() || '', !!is_matrix, comp.id);
      await db.prepare('DELETE FROM composite_cm_members WHERE composite_id = ?').run(comp.id);
      await db.prepare('DELETE FROM composite_cm_connections WHERE composite_id = ?').run(comp.id);
      await _deleteMatrixData(db, comp.id);
      await _insertMembers(db, comp.id, members);
      await _insertConnections(db, comp.id, connections);
      if (is_matrix) {
        await _insertMatrixColumns(db, comp.id, matrixColumns);
        await _insertMatrixModes(db, comp.id, matrixModes);
      }

      const changeSentences = describeCompositeChanges(oldDetail, members, !!is_matrix, matrixColumns, matrixModes);
      const description2 = changeSentences.length
        ? `Composite CM type '${name.trim()}': ${changeSentences.join('; ')}`
        : `Composite CM type '${name.trim()}' updated`;

      await recordAudit(db, {
        projectId: req.params.projectId,
        entityType: 'CompositeCmType',
        entityId: comp.id,
        action: 'UPDATE',
        description: description2,
        source: 'ui',
        location: locationFor(is_matrix),
        objectLabel: `Composite - ${name.trim()}`,
        contextCmType: name.trim(),
      });
    })();

    res.json({ success: true });
  } catch (err) {
    if (err.message?.toLowerCase().includes('unique') || err.code === '23505') return res.status(409).json({ error: `Name "${req.body?.name}" already exists` });
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/projects/:projectId/composite-cm-types/:id ────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const db = getDb();
    const comp = await db.prepare('SELECT id, name, is_matrix FROM composite_cm_types WHERE id = ? AND project_id = ?').get(req.params.id, req.params.projectId);
    if (!comp) return res.status(404).json({ error: 'Not found' });
    await db.transaction(async () => {
      await recordAudit(db, {
        projectId: req.params.projectId,
        entityType: 'CompositeCmType',
        entityId: comp.id,
        action: 'DELETE',
        description: `Composite CM type '${comp.name}' deleted`,
        source: 'ui',
        location: locationFor(comp.is_matrix),
        objectLabel: `Composite - ${comp.name}`,
        contextCmType: comp.name,
      });
      await _deleteMatrixData(db, req.params.id);
      await db.prepare('DELETE FROM composite_cm_connections WHERE composite_id = ?').run(req.params.id);
      await db.prepare('DELETE FROM composite_cm_members WHERE composite_id = ?').run(req.params.id);
      await db.prepare('DELETE FROM composite_cm_types WHERE id = ?').run(req.params.id);
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Private helpers ───────────────────────────────────────────────────────────

// Loads just the matrix shape (columns/modes/cells) for diffing against a
// PUT body before the old rows are deleted. Lighter than the full GET detail
// since members/connections aren't needed for the audit diff.
async function _loadCompositeDetail(db, comp) {
  if (!comp.is_matrix) return { is_matrix: false, matrixColumns: [], matrixModes: [] };

  const matrixColumnRows = await db.prepare(
    'SELECT column_name FROM composite_matrix_columns WHERE composite_id = ? ORDER BY sort_order, id'
  ).all(comp.id);
  const matrixColumns = matrixColumnRows.map(r => r.column_name);

  const modesRaw = await db.prepare(
    'SELECT * FROM composite_matrix_modes WHERE composite_id = ? ORDER BY sort_order, id'
  ).all(comp.id);

  const matrixModes = [];
  for (const m of modesRaw) {
    const cells = await db.prepare(
      'SELECT column_name, value FROM composite_matrix_cells WHERE mode_id = ?'
    ).all(m.id);
    const cellMap = {};
    for (const c of cells) cellMap[c.column_name] = c.value;
    matrixModes.push({ id: m.id, mode_nr: m.mode_nr, mode_name: m.mode_name, cells: cellMap });
  }

  return { is_matrix: true, matrixColumns, matrixModes };
}

async function _deleteMatrixData(db, compId) {
  // Delete cells via modes
  const modes = await db.prepare('SELECT id FROM composite_matrix_modes WHERE composite_id = ?').all(compId);
  for (const m of modes) {
    await db.prepare('DELETE FROM composite_matrix_cells WHERE mode_id = ?').run(m.id);
  }
  await db.prepare('DELETE FROM composite_matrix_modes WHERE composite_id = ?').run(compId);
  await db.prepare('DELETE FROM composite_matrix_columns WHERE composite_id = ?').run(compId);
}

async function _insertMatrixColumns(db, compId, columns) {
  const stmt = db.prepare(
    'INSERT INTO composite_matrix_columns (composite_id, column_name, sort_order) VALUES (?, ?, ?)'
  );
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col?.trim()) await stmt.run(compId, col.trim(), i);
  }
}

async function _insertMatrixModes(db, compId, modes) {
  const modeStmt = db.prepare(
    'INSERT INTO composite_matrix_modes (composite_id, mode_nr, mode_name, sort_order) VALUES (?, ?, ?, ?)'
  );
  const cellStmt = db.prepare(
    'INSERT INTO composite_matrix_cells (mode_id, column_name, value) VALUES (?, ?, ?)'
  );
  for (let i = 0; i < modes.length; i++) {
    const m = modes[i];
    const row = await modeStmt.run(compId, m.mode_nr ?? i, m.mode_name ?? '', i);
    const modeId = row.lastInsertRowid;
    const cells = m.cells || {};
    for (const [col, val] of Object.entries(cells)) {
      if (col?.trim()) await cellStmt.run(modeId, col.trim(), parseInt(val) || 0);
    }
  }
}

async function _insertConnections(db, compId, connections) {
  const stmt = db.prepare(`
    INSERT INTO composite_cm_connections
      (composite_id, from_member_idx, from_var_name, to_member_idx, to_var_name, conn_type, static_value, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < connections.length; i++) {
    const c = connections[i];
    const type = c.conn_type;

    if (type === 'value') {
      const staticValue = c.value_mode === 'derived'
        ? JSON.stringify({
            mode: 'derived',
            column: c.column || '',
            prefix: c.prefix || '',
            suffix: c.suffix || '',
          })
        : (c.static_value ?? '');
      await stmt.run(
        compId,
        -1,
        '',
        c.to_member_idx,
        c.to_var_name || '',
        'value',
        staticValue,
        i,
      );
    } else if (type === 'io_connection') {
      // IO Connection: encode block_name, prefix, suffix, dtype, required, childBlocks in static_value as JSON
      const childBlocks = c.childBlocks && Array.isArray(c.childBlocks) ? c.childBlocks : [];
      await stmt.run(
        compId,
        -1,
        '',
        c.to_member_idx,
        c.to_var_name || '',
        'io_connection',
        JSON.stringify({
          block_name: c.block_name || '',
          prefix: c.prefix || '',
          suffix: c.suffix || '',
          dtype: c.dtype || '',
          required: c.required ? 1 : 0,
          childBlocks,
        }),
        i,
      );
    } else {
      // interconnection (default)
      await stmt.run(
        compId,
        c.from_member_idx ?? -1,
        c.from_var_name || '',
        c.to_member_idx,
        c.to_var_name || '',
        'interconnection',
        null,
        i,
      );
    }
  }
}

async function _insertMembers(db, compId, members) {
  const stmt = db.prepare(`
    INSERT INTO composite_cm_members
      (composite_id, cm_type_name, hierarchy_folder, name_prefix, name_suffix, is_primary, scope, roles, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    const roles = m.roles && Object.keys(m.roles).length > 0 ? JSON.stringify(m.roles) : null;
    await stmt.run(
      compId,
      (m.cm_type_name || '').trim(),
      // Blank folder is intentional — the member's CM lands directly in the unit
      // path (rIX/DE01/React01) with no extra subfolder. Do NOT coerce to 'CM'.
      (m.hierarchy_folder || '').trim(),
      (m.name_prefix || '').trim(),
      (m.name_suffix || '').trim(),
      !!m.is_primary,
      m.scope === 'project' ? 'project' : 'unit',
      roles,
      i,
    );
  }
}

module.exports = router;
// Exported so the library export/import routes can serialize/recreate
// composite trees without duplicating the insert/matrix logic.
module.exports._insertMembers = _insertMembers;
module.exports._insertConnections = _insertConnections;
module.exports._insertMatrixColumns = _insertMatrixColumns;
module.exports._insertMatrixModes = _insertMatrixModes;
module.exports._deleteMatrixData = _deleteMatrixData;

// Fetch one composite with full detail (members, connections, matrix data).
// Same shape as GET /:id — extracted so it can be reused by library export.
async function getCompositeDetail(db, compositeId) {
  const comp = await db.prepare('SELECT * FROM composite_cm_types WHERE id = ?').get(compositeId);
  if (!comp) return null;
  let members = await db.prepare(
    'SELECT * FROM composite_cm_members WHERE composite_id = ? ORDER BY sort_order, id'
  ).all(compositeId);
  members = members.map(m => ({
    ...m,
    roles: m.roles ? (typeof m.roles === 'string' ? JSON.parse(m.roles) : m.roles) : {},
  }));
  let connections = await db.prepare(
    'SELECT * FROM composite_cm_connections WHERE composite_id = ? ORDER BY sort_order, id'
  ).all(compositeId);

  connections = connections.map(c => {
    if (c.conn_type === 'io_connection' && c.static_value) {
      try {
        const meta = JSON.parse(c.static_value);
        return { ...c, ...meta };
      } catch (e) {
        return c;
      }
    }
    if (c.conn_type === 'value' && c.static_value) {
      try {
        const meta = JSON.parse(c.static_value);
        if (meta && meta.mode === 'derived') {
          return { ...c, value_mode: 'derived', column: meta.column || '', prefix: meta.prefix || '', suffix: meta.suffix || '' };
        }
      } catch (e) {
        // plain static string — not JSON, fall through
      }
      return { ...c, value_mode: 'static' };
    }
    return c;
  });

  const matrixColumnRows = await db.prepare(
    'SELECT column_name FROM composite_matrix_columns WHERE composite_id = ? ORDER BY sort_order, id'
  ).all(compositeId);
  const matrixColumns = matrixColumnRows.map(r => r.column_name);

  const modesRaw = await db.prepare(
    'SELECT * FROM composite_matrix_modes WHERE composite_id = ? ORDER BY sort_order, id'
  ).all(compositeId);

  const matrixModes = [];
  for (const m of modesRaw) {
    const cells = await db.prepare(
      'SELECT column_name, value FROM composite_matrix_cells WHERE mode_id = ?'
    ).all(m.id);
    const cellMap = {};
    for (const c of cells) cellMap[c.column_name] = c.value;
    matrixModes.push({ id: m.id, mode_nr: m.mode_nr, mode_name: m.mode_name, sort_order: m.sort_order, cells: cellMap });
  }

  return { ...comp, members, connections, matrixColumns, matrixModes };
}
module.exports.getCompositeDetail = getCompositeDetail;
