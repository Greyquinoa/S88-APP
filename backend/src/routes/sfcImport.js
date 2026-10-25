// src/routes/sfcImport.js — EPH pool endpoints.
//
// Uploaded SimaticML files are only a way of feeding EquipmentPhases (EPH) into
// a per-project pool, like the Library import. Phases belong to the project,
// not to the file they came from: they are listed, viewed, exported and
// deleted from the pool independently of any upload.
//
// Routes only orchestrate: parsing/serialization/projection logic lives in
// backend/src/importer/simaticml/.
'use strict';
const express = require('express');
const multer = require('multer');
const { getDb } = require('../db');
const { parseSimaticMLBuffer, findEquipmentPhases, attr } = require('../importer/simaticml/parser');
const { summarizePhase } = require('../importer/simaticml/extract');
const { buildPhaseBlob, captureDocumentInfo } = require('../importer/simaticml/store');
const { projectParameters, projectSfc } = require('../importer/simaticml/project');
const { serializeEnvelope } = require('../importer/simaticml/serializer');
const {
  getTemplateStatus, applyTemplate, collectIds, TemplateError, TemplateConflictError,
} = require('../importer/simaticml/templates');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

function err(res, code, msg) {
  return res.status(code).json({ error: msg });
}

function parseIds(raw) {
  return [...new Set(String(raw || '').split(',').map(s => parseInt(s, 10)).filter(Number.isInteger))];
}

const LIST_COLS = `id, project_id, folder_id, name, folder_path, source_file_name,
  chain_count, step_count, transition_count, parameter_count, created_at`;

// ── Preview: list the phases in a file without importing anything ─────────────
// POST /api/sfc-import/project/:projectId/preview   multipart: field "sfcfile"
router.post('/project/:projectId/preview', upload.single('sfcfile'), async (req, res) => {
  try {
    const db = getDb();
    const projectId = parseInt(req.params.projectId, 10);
    if (!req.file) return err(res, 400, 'No file uploaded');

    const { document } = await parseSimaticMLBuffer(req.file.buffer);
    const found = findEquipmentPhases(document);
    if (!found.length) return err(res, 400, 'No EquipmentPhase folders found in this file.');

    const existing = new Set(
      (await db.prepare('SELECT name FROM sfc_equipment_phases WHERE project_id=?').all(projectId)).map(r => r.name)
    );
    res.json({
      fileName: req.file.originalname,
      phases: found.map(({ node, path }) => ({
        folderId: attr(node, 'ID'),
        name: attr(node, 'Name'),
        path,
        summary: summarizePhase(node),
        existsInPool: existing.has(attr(node, 'Name')),
      })),
    });
  } catch (e) {
    console.error('[sfc-import] preview failed:', e);
    err(res, e.name === 'UnsafeXmlError' ? 400 : 500, e.message || 'Preview failed');
  }
});

// ── Import the chosen phases of a file into the pool ──────────────────────────
// POST /api/sfc-import/project/:projectId/upload
// multipart: field "sfcfile" + field "selectedFolderIds" (JSON array of folder IDs)
// A phase whose name already exists in the project's pool is replaced in place.
router.post('/project/:projectId/upload', upload.single('sfcfile'), async (req, res) => {
  try {
    const db = getDb();
    const projectId = parseInt(req.params.projectId, 10);

    if (!(await db.prepare('SELECT id FROM projects WHERE id=?').get(projectId))) {
      return err(res, 404, 'Project not found');
    }
    if (!req.file) return err(res, 400, 'No file uploaded');

    let selected;
    try { selected = JSON.parse(req.body.selectedFolderIds || '[]'); } catch { selected = []; }
    if (!Array.isArray(selected) || !selected.length) return err(res, 400, 'No phases selected for import.');
    const selectedSet = new Set(selected);

    const { document, rootKey } = await parseSimaticMLBuffer(req.file.buffer);
    const phases = findEquipmentPhases(document).filter(({ node }) => selectedSet.has(attr(node, 'ID')));
    if (!phases.length) return err(res, 400, 'None of the selected phases were found in this file.');

    const documentInfo = JSON.stringify(captureDocumentInfo(rootKey, document));
    const fileName = req.file.originalname;

    const result = await db.transaction(async () => {
      const impRow = await db.prepare(`
        INSERT INTO sfc_imports (project_id, file_name, file_size_bytes, document_info, phase_count, imported_by, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        projectId, fileName, req.file.size, documentInfo, phases.length,
        req.user?.email || null,   // identity comes from the session, not the client
        req.user?.id || null,
      );
      const importId = impRow.lastInsertRowid;

      const out = [];
      for (const { node, path } of phases) {
        const summary = summarizePhase(node);
        const folderId = attr(node, 'ID');
        const name = attr(node, 'Name');
        const blob = JSON.stringify(buildPhaseBlob(node));
        const folderPath = JSON.stringify(path);

        const existing = await db.prepare(
          'SELECT id FROM sfc_equipment_phases WHERE project_id=? AND name=?'
        ).get(projectId, name);

        let id;
        if (existing) {
          id = existing.id;
          await db.prepare(`
            UPDATE sfc_equipment_phases
               SET import_id=?, folder_id=?, folder_path=?, phase_json=?, document_info=?, source_file_name=?,
                   chain_count=?, step_count=?, transition_count=?, parameter_count=?
             WHERE id=?
          `).run(importId, folderId, folderPath, blob, documentInfo, fileName,
            summary.chainCount, summary.stepCount, summary.transitionCount, summary.parameterCount, id);
        } else {
          id = (await db.prepare(`
            INSERT INTO sfc_equipment_phases
              (project_id, import_id, folder_id, name, folder_path, phase_json, document_info, source_file_name,
               chain_count, step_count, transition_count, parameter_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(projectId, importId, folderId, name, folderPath, blob, documentInfo, fileName,
            summary.chainCount, summary.stepCount, summary.transitionCount, summary.parameterCount)).lastInsertRowid;
        }
        out.push({ id, name, replaced: !!existing, summary });
      }
      return out;
    })();

    res.json({
      fileName,
      added: result.filter(p => !p.replaced).length,
      replaced: result.filter(p => p.replaced).length,
      phases: result,
    });
  } catch (e) {
    console.error('[sfc-import] upload failed:', e);
    err(res, e.name === 'UnsafeXmlError' ? 400 : 500, e.message || 'Upload failed');
  }
});

// ── List the project's EPH pool ───────────────────────────────────────────────
// GET /api/sfc-import/project/:projectId/phases
router.get('/project/:projectId/phases', async (req, res) => {
  try {
    const projectId = parseInt(req.params.projectId, 10);
    const rows = await getDb().prepare(
      `SELECT ${LIST_COLS} FROM sfc_equipment_phases WHERE project_id=? ORDER BY name`
    ).all(projectId);
    res.json(rows.map(p => ({ ...p, folder_path: JSON.parse(p.folder_path || '[]') })));
  } catch (e) {
    err(res, 500, e.message);
  }
});

// ── Export selected phases from the pool as one file ──────────────────────────
// GET /api/sfc-import/project/:projectId/export?ids=1,2,3
router.get('/project/:projectId/export', async (req, res) => {
  try {
    const db = getDb();
    const projectId = parseInt(req.params.projectId, 10);
    const ids = parseIds(req.query.ids);
    if (!ids.length) return err(res, 400, 'No phases selected for export.');

    const rows = await db.prepare(`
      SELECT id, name, phase_json, document_info FROM sfc_equipment_phases
       WHERE project_id=? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY name
    `).all(projectId, ...ids);
    if (!rows.length) return err(res, 404, 'Selected phases not found in this project.');

    // JSONB columns come back from node-postgres as plain objects.
    const xml = serializeEnvelope(rows[0].document_info || {}, rows.map(r => r.phase_json));
    const outName = rows.length === 1 ? `${rows[0].name}.xml` : `EPH_export_${rows.length}_phases.xml`;
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
    res.send(xml);
  } catch (e) {
    console.error('[sfc-import] pool export failed:', e);
    err(res, 500, e.message);
  }
});

// ── Delete phases from the pool ───────────────────────────────────────────────
// DELETE /api/sfc-import/project/:projectId/phases?ids=1,2,3
router.delete('/project/:projectId/phases', async (req, res) => {
  try {
    const projectId = parseInt(req.params.projectId, 10);
    const ids = parseIds(req.query.ids);
    if (!ids.length) return err(res, 400, 'No phases specified.');
    const result = await getDb().prepare(
      `DELETE FROM sfc_equipment_phases WHERE project_id=? AND id IN (${ids.map(() => '?').join(',')})`
    ).run(projectId, ...ids);
    res.json({ ok: true, deleted: result.rowCount });
  } catch (e) {
    err(res, 500, e.message);
  }
});

// ── One phase's projected detail (parameters + SFC) ───────────────────────────
// GET /api/sfc-import/phases/:phaseId
router.get('/phases/:phaseId', async (req, res) => {
  try {
    const phaseId = parseInt(req.params.phaseId, 10);
    const row = await getDb().prepare(`
      SELECT id, project_id, folder_id, name, folder_path, source_file_name, phase_json
        FROM sfc_equipment_phases WHERE id=?
    `).get(phaseId);
    if (!row) return err(res, 404, 'Phase not found');

    // phase_json is JSONB — already a plain object; folder_path is TEXT.
    const phaseBlob = row.phase_json;
    res.json({
      id: row.id,
      folderId: row.folder_id,
      name: row.name,
      folderPath: JSON.parse(row.folder_path || '[]'),
      sourceFileName: row.source_file_name,
      parameters: projectParameters(phaseBlob),
      sfc: projectSfc(phaseBlob),
      template: (() => { try { return getTemplateStatus(phaseBlob); } catch { return null; } })(),
    });
  } catch (e) {
    console.error('[sfc-import] phase detail failed:', e);
    err(res, 500, e.message);
  }
});

// ── Apply a generation template (position texts + sequences) ──────────────────
// POST /api/sfc-import/phases/:phaseId/apply-template   body: { templateId?, overwrite? }
// Without `overwrite`, existing position texts / populated sequences yield 409 with
// the list of what would be replaced; the client confirms once and re-sends.
router.post('/phases/:phaseId/apply-template', async (req, res) => {
  try {
    const db = getDb();
    const phaseId = parseInt(req.params.phaseId, 10);
    const row = await db.prepare('SELECT id, project_id, phase_json FROM sfc_equipment_phases WHERE id=?').get(phaseId);
    if (!row) return err(res, 404, 'Phase not found');

    // Other phases of the project end up in the same export file, so their IDs must stay free too.
    const usedIds = [];
    const others = await db.prepare(
      'SELECT phase_json FROM sfc_equipment_phases WHERE project_id=? AND id<>?'
    ).all(row.project_id, phaseId);
    for (const other of others) {
      if (other.phase_json?.node) usedIds.push(...collectIds(other.phase_json.node));
    }

    const { blob, report } = applyTemplate(row.phase_json, {
      templateId: req.body?.templateId,
      overwrite: req.body?.overwrite === true,
      usedIds,
    });

    const summary = summarizePhase(blob.node);
    await db.prepare(`
      UPDATE sfc_equipment_phases
         SET phase_json=?, chain_count=?, step_count=?, transition_count=?, parameter_count=?
       WHERE id=?
    `).run(JSON.stringify(blob), summary.chainCount, summary.stepCount, summary.transitionCount, summary.parameterCount, phaseId);

    res.json({ ok: true, report });
  } catch (e) {
    if (e instanceof TemplateConflictError) {
      return res.status(409).json({ error: e.message, code: e.code, conflicts: e.conflicts });
    }
    if (e instanceof TemplateError) return res.status(422).json({ error: e.message, code: e.code });
    console.error('[sfc-import] apply-template failed:', e);
    err(res, 500, e.message);
  }
});

// ── Single-phase export ───────────────────────────────────────────────────────
// GET /api/sfc-import/phases/:phaseId/export
router.get('/phases/:phaseId/export', async (req, res) => {
  try {
    const phaseId = parseInt(req.params.phaseId, 10);
    const row = await getDb().prepare(
      'SELECT name, phase_json, document_info FROM sfc_equipment_phases WHERE id=?'
    ).get(phaseId);
    if (!row) return err(res, 404, 'Phase not found');

    const xml = serializeEnvelope(row.document_info || {}, [row.phase_json]);
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', `attachment; filename="${row.name}.xml"`);
    res.send(xml);
  } catch (e) {
    console.error('[sfc-import] single-phase export failed:', e);
    err(res, 500, e.message);
  }
});

module.exports = router;
