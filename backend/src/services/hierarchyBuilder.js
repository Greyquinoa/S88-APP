// services/hierarchyBuilder.js — Build ISA-88 hierarchy from io_tags
'use strict';

const S88_TYPE = {
  ProcessCell:     'ProcessCell',
  Unit:            'Unit',
  Standard:        null,        // plain folder, no ISA-88 type
  EquipmentModule: 'EMOD',
  ControlModule:   null,
};

// Valid levels a hierarchy path segment can be assigned to
const VALID_LEVELS = ['ProcessCell', 'Unit', 'Standard', 'EquipmentModule'];

/**
 * Build io_hierarchy_nodes from mapped io_tags.
 *
 * levelMap: array mapping each slash-segment position to an ISA-88 level name.
 *   e.g. ['Area','ProcessCell','Unit'] or ['ProcessCell','Unit'] or ['Unit','EquipmentModule']
 *   Defaults to ['Area','ProcessCell','Unit','EquipmentModule'].
 *   Segments beyond the levelMap length are ignored.
 *
 * Returns { nodeCount, levels: { ... } }
 */
async function buildHierarchy(db, importId, levelMap) {
  const tags = await db.prepare(`
    SELECT *
    FROM io_tags
    WHERE import_id = ?
    ORDER BY hierarchy, instrument_tag, tag_name
  `).all(importId);

  // Detect actual max segment depth from the data
  let maxDepth = 0;
  for (const tag of tags) {
    const parts = (tag.hierarchy || '').split('/').filter(s => s.trim());
    if (parts.length > maxDepth) maxDepth = parts.length;
  }
  if (maxDepth === 0) maxDepth = 2; // fallback

  // Build effective level map:
  //  - Use caller-supplied levelMap for the positions it covers
  //  - Fill any remaining positions (beyond levelMap) with 'Standard'
  const suppliedMap = (Array.isArray(levelMap) && levelMap.length > 0)
    ? levelMap.filter(l => VALID_LEVELS.includes(l))
    : [];

  const map = [];
  for (let i = 0; i < maxDepth; i++) {
    map.push(suppliedMap[i] ?? 'Standard');
  }

  // Clear any previous hierarchy for this import
  await db.prepare('DELETE FROM io_hierarchy_nodes WHERE import_id = ?').run(importId);
  await db.prepare('UPDATE io_tags SET hierarchy_node_id = NULL WHERE import_id = ?').run(importId);

  // node registry: key → { key, level, name, parentKey, sortOrder, sourceTagIds[] }
  const registry = new Map();

  function getOrCreate(level, rawName, parentKey) {
    const name = (rawName || '').trim() || `(unnamed ${level})`;
    const key  = `${level}::${name}::${parentKey ?? '__root__'}`;
    if (registry.has(key)) return registry.get(key);
    const node = { key, level, name, parentKey: parentKey ?? null, sortOrder: registry.size, sourceTagIds: [] };
    registry.set(key, node);
    return node;
  }

  // ── Build tree ─────────────────────────────────────────────────────
  // hierarchy field: "Segment0/Segment1/..." — each segment mapped to levelMap[i].
  // instrument_tag (or tag_name fallback) collapses multiple IO rows into one CM node.
  for (const tag of tags) {
    const cmKey = (tag.instrument_tag || tag.tag_name || '').trim();
    if (!cmKey) continue;  // skip rows with no identity

    const parts = (tag.hierarchy || '').split('/').map(s => s.trim()).filter(Boolean);

    // Build the ancestor chain from levelMap
    let parentKey = null;
    for (let i = 0; i < map.length; i++) {
      const segment = parts[i];
      if (!segment) continue;  // optional level — skip if not present in this row
      parentKey = getOrCreate(map[i], segment, parentKey).key;
    }

    const cmNode = getOrCreate('ControlModule', cmKey, parentKey);
    cmNode.sourceTagIds.push(tag.id);
  }

  // ── Topological insert (parents before children) ───────────────────
  const sorted = topoSort([...registry.values()]);
  const dbIds  = {};  // key → DB id

  const insertNode = db.prepare(`
    INSERT INTO io_hierarchy_nodes
      (import_id, parent_id, level, name, s88_type, sort_order)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  // Node inserts must stay sequential (children need their parent's freshly
  // assigned id), but tag-linking doesn't depend on insert order — collected
  // here and flushed in batches after the node tree is built, instead of one
  // UPDATE per source tag (this was the loop that made hierarchy building on
  // large imports as slow as the per-row insert loop it sits next to).
  const tagLinks = []; // { tagId, nodeId }

  await db.transaction(async () => {
    for (const node of sorted) {
      const parentDbId = node.parentKey ? (dbIds[node.parentKey] ?? null) : null;
      const row = await insertNode.run(
        importId, parentDbId, node.level, node.name,
        S88_TYPE[node.level] ?? null, node.sortOrder
      );
      dbIds[node.key] = row.lastInsertRowid;

      if (node.level === 'ControlModule') {
        for (const tid of node.sourceTagIds) {
          tagLinks.push({ tagId: tid, nodeId: row.lastInsertRowid });
        }
      }
    }

    const LINK_BATCH_SIZE = 500;
    for (let i = 0; i < tagLinks.length; i += LINK_BATCH_SIZE) {
      await linkTagBatch(db, tagLinks.slice(i, i + LINK_BATCH_SIZE));
    }
  })();

  // Count by level
  const levels = {};
  for (const node of registry.values()) levels[node.level] = (levels[node.level] || 0) + 1;

  return { nodeCount: registry.size, levels, effectiveLevelMap: map };
}

// One UPDATE ... FROM (VALUES ...) for up to a batch's worth of tag→node
// links, instead of one UPDATE per tag.
async function linkTagBatch(db, rows) {
  if (!rows.length) return;
  const values = rows.map(() => '(?::int,?::int)').join(',');
  const params = rows.flatMap(r => [r.tagId, r.nodeId]);
  await db.prepare(`
    UPDATE io_tags AS t SET
      hierarchy_node_id = v.node_id,
      updated_at         = NOW()
    FROM (VALUES ${values}) AS v(tag_id, node_id)
    WHERE t.id = v.tag_id
  `).run(...params);
}

function topoSort(nodes) {
  const byKey  = Object.fromEntries(nodes.map(n => [n.key, n]));
  const order  = [];
  const visited = new Set();
  function visit(key) {
    if (visited.has(key)) return;
    const n = byKey[key];
    if (!n) return;
    if (n.parentKey) visit(n.parentKey);
    visited.add(key);
    order.push(n);
  }
  nodes.forEach(n => visit(n.key));
  return order;
}

/**
 * Load the full hierarchy tree for an import as a nested structure.
 */
async function loadHierarchyTree(db, importId) {
  const nodes = await db.prepare(`
    SELECT n.*, COUNT(t.id) AS tag_count
    FROM io_hierarchy_nodes n
    LEFT JOIN io_tags t ON t.hierarchy_node_id = n.id
    WHERE n.import_id = ?
    GROUP BY n.id
    ORDER BY n.sort_order, n.id
  `).all(importId);

  const byId  = {};
  const roots = [];
  for (const n of nodes) { n.children = []; byId[n.id] = n; }
  for (const n of nodes) {
    if (n.parent_id && byId[n.parent_id]) byId[n.parent_id].children.push(n);
    else if (!n.parent_id) roots.push(n);
  }
  return roots;
}

/**
 * Promote approved hierarchy to project_hierarchy_folders and
 * approved tags to project_instances.
 * Returns { folders: N, instances: N }
 */
async function promoteToProject(db, importId, projectId) {
  const nodes = await db.prepare(`
    SELECT * FROM io_hierarchy_nodes WHERE import_id = ? ORDER BY sort_order, id
  `).all(importId);

  // One instance per CM node — pick the best assigned_cm_type across all IO rows in that node.
  // Priority: manual_override > approved > auto. Dedup in JS (no window functions needed).
  const STATUS_RANK = { manual_override: 1, approved: 2, auto: 3 };
  const allCmRows = await db.prepare(`
    SELECT n.id AS node_id, n.name AS node_name, n.parent_id AS node_parent_id,
           t.assigned_cm_type, t.assignment_status, t.assignment, t.id AS tag_id
    FROM io_hierarchy_nodes n
    JOIN io_tags t ON t.hierarchy_node_id = n.id
    WHERE n.import_id = ?
      AND t.assignment_status IN ('auto','manual_override','approved')
      AND t.assigned_cm_type IS NOT NULL AND t.validation_status != 'error'
    ORDER BY t.id
  `).all(importId);

  // Keep best row per node_id
  const bestByNode = new Map();
  for (const row of allCmRows) {
    const existing = bestByNode.get(row.node_id);
    const rank = STATUS_RANK[row.assignment_status] ?? 99;
    const existingRank = existing ? (STATUS_RANK[existing.assignment_status] ?? 99) : 100;
    if (!existing || rank < existingRank) bestByNode.set(row.node_id, row);
  }
  const approvedTags = [...bestByNode.values()];

  // Map: io_hierarchy_node id → project_hierarchy_folder id
  const nodeToFolderId = {};

  const maxSO = (await db.prepare(
    'SELECT MAX(sort_order) AS m FROM project_hierarchy_folders WHERE project_id=?'
  ).get(projectId))?.m || 0;
  let folSO = maxSO + 1;

  const maxInstSO = (await db.prepare(
    'SELECT MAX(sort_order) AS m FROM project_instances WHERE project_id=?'
  ).get(projectId))?.m || 0;
  let instSO = maxInstSO + 1;

  let foldersCreated = 0, instancesCreated = 0, instancesUpdated = 0;
  // AS values in the import that match no controller — reported back so the user
  // knows which instances arrived without a controller assignment.
  let unmatchedAs = [];

  await db.transaction(async () => {
    // Helper: Find or create a folder by path
    const folderPathCache = new Map();
    const ensureFolderPath = async (parentId, folderPath) => {
      if (!folderPath) return parentId;
      const segs = (folderPath || '').split('/').map(s => s.trim()).filter(Boolean);
      let cur = parentId;
      for (const seg of segs) {
        const key = `${cur ?? 'root'}::${seg}`;
        if (folderPathCache.has(key)) {
          cur = folderPathCache.get(key);
        } else {
          // Reuse existing folder or create new one
          const existing = await db.prepare(`
            SELECT id FROM project_hierarchy_folders
            WHERE project_id=? AND parent_id IS NOT DISTINCT FROM ? AND name=?
          `).get(projectId, cur, seg);

          if (existing) {
            cur = existing.id;
          } else {
            const row = await db.prepare(`
              INSERT INTO project_hierarchy_folders
                (project_id, parent_id, name, s88_type, sort_order)
              VALUES (?,?,?,?,?)
            `).run(projectId, cur, seg, null, folSO++);
            cur = row.lastInsertRowid;
            foldersCreated++;
          }
          folderPathCache.set(key, cur);
        }
      }
      return cur;
    };

    // Only promote non-CM nodes to hierarchy folders
    const folderNodes = nodes.filter(n => n.level !== 'ControlModule');

    // Topological order (parent_id is already in DB order since nodes ordered by sort_order)
    for (const node of folderNodes) {
      const parentFolderId = node.parent_id ? (nodeToFolderId[node.parent_id] ?? null) : null;

      // Reuse existing folder with same name + parent
      const existing = await db.prepare(`
        SELECT id FROM project_hierarchy_folders
        WHERE project_id=? AND name=? AND (parent_id IS NOT DISTINCT FROM ? OR parent_id = ?)
      `).get(projectId, node.name, parentFolderId, parentFolderId);

      if (existing) {
        nodeToFolderId[node.id] = existing.id;
      } else {
        const row = await db.prepare(`
          INSERT INTO project_hierarchy_folders
            (project_id, parent_id, name, s88_type, sort_order)
          VALUES (?,?,?,?,?)
        `).run(projectId, parentFolderId, node.name, node.s88_type || null, folSO++);
        nodeToFolderId[node.id] = row.lastInsertRowid;
        foldersCreated++;
      }

      // Mark node as promoted
      await db.prepare(
        'UPDATE io_hierarchy_nodes SET promoted=true, promoted_folder_id=? WHERE id=?'
      ).run(nodeToFolderId[node.id], node.id);
    }

    // ── AS assignment → controller ──────────────────────────────────────────
    // The AS column names a *controller* (e.g. "AS01"), matching
    // hw_controllers.T16_Controller_TagName — it is NOT a user project. The user
    // project is a property of the controller, so it is read from the matched
    // controller rather than invented from the AS string. This is why the AS
    // value is no longer auto-registered into project_user_projects: doing so
    // created phantom user projects (an "AS101" project that no controller and
    // no PCS7 export ever referred to).
    //
    // An AS with no matching controller resolves to null. The instance is still
    // created, shows as unassigned in the grid, and blocks generation until the
    // user picks a controller — better than guessing the wrong one.
    const controllerRows = await db.prepare(
      `SELECT id, T16_Controller_TagName AS tag_name, user_project
         FROM hw_controllers WHERE project_id = ?`
    ).all(projectId);
    const controllerByAs = new Map(
      controllerRows
        .filter(c => c.tag_name)
        .map(c => [String(c.tag_name).trim().toUpperCase(), c])
    );
    const controllerFor = asgn => {
      const key = (asgn || '').trim().toUpperCase();
      return key ? (controllerByAs.get(key) ?? null) : null;
    };
    const controllerIdFor = asgn => controllerFor(asgn)?.id ?? null;
    // user_project comes from the controller; unmatched AS values contribute
    // nothing rather than fabricating a project name.
    const userProjectFor = asgn => controllerFor(asgn)?.user_project || '';

    // Surface AS values that match no controller so the import result can tell
    // the user which ones need attention, instead of failing silently.
    unmatchedAs = [...new Set(
      approvedTags
        .map(t => (t.assignment || '').trim())
        .filter(Boolean)
        .filter(a => !controllerFor(a))
    )];

    // Cache composite CM type lookups by name (assigned_cm_type is now a composite name)
    const compositeCache = new Map();
    async function resolveComposite(name) {
      if (compositeCache.has(name)) return compositeCache.get(name);
      const comp = await db.prepare('SELECT * FROM composite_cm_types WHERE name=? AND project_id=?').get(name, projectId);
      if (!comp) { compositeCache.set(name, null); return null; }
      const members = await db.prepare(
        'SELECT * FROM composite_cm_members WHERE composite_id=? ORDER BY sort_order, id'
      ).all(comp.id);
      // Load IO connection rules for this composite
      let connRules = await db.prepare(
        'SELECT * FROM composite_cm_connections WHERE composite_id=? AND conn_type=? ORDER BY sort_order, id'
      ).all(comp.id, 'io_connection');
      connRules = connRules.map(c => {
        try {
          const meta = c.static_value ? JSON.parse(c.static_value) : {};
          return { ...c, ...meta };
        } catch (e) {
          return c;
        }
      });
      const result = { comp, members, ioConnections: connRules };
      compositeCache.set(name, result);
      return result;
    }

    // Extract IO connection rules for a given CM type in a composite
    function getIOConnectionsForMember(composite, memberIdx) {
      if (!composite || !composite.ioConnections) return [];
      // Filter rules that target this member's CM type
      const member = composite.members[memberIdx];
      if (!member) return [];
      // Convert composite-level connection rules into instance-level format.
      // Stored shape (composite_cm_connections + decoded static_value JSON):
      //   to_member_idx → member this rule targets
      //   to_var_name   → the block pin (parameter) that gets the dummy signal
      //   block_name    → the sub-block within the member's CM type (from meta JSON)
      //   prefix/suffix → wrap the instrument tag to build the dummy signal name
      //   dtype         → IO direction/type (DI/DO/AI/AO)
      //   childBlocks   → array of child block names that cascade with this parent
      return composite.ioConnections
        .filter(c => Number(c.to_member_idx) === Number(memberIdx))  // Rules targeting this member
        .map(c => ({
          target_block: c.block_name || '',
          target_pin: c.to_var_name || '',
          prefix: c.prefix || '',
          suffix: c.suffix || '',
          signal_type: c.dtype || c.signal_type || 'DI',
          required: c.required ? 1 : 0,
          childBlocks: (Array.isArray(c.childBlocks) ? c.childBlocks : []) || [],
        }));
    }

    // Create one or more project_instances per CM node.
    // If assigned_cm_type matches a composite, expand its members; otherwise insert raw.
    let groupCounter = instSO * 1000; // unique composite group id base

    for (const tag of approvedTags) {
      const baseFolderId = tag.node_parent_id ? (nodeToFolderId[tag.node_parent_id] ?? null) : null;

      // Avoid duplicate base instance names. A row can already be here because
      // unit-type expansion ran first — that row is the same physical device, so
      // flag it as imported too (making it OK at reconciliation) rather than
      // leaving it looking purely generated. Mirrors the existing-row branch in
      // expandUnitInstances for the opposite ordering.
      const existing = await db.prepare(
        'SELECT id FROM project_instances WHERE project_id=? AND instance_name=?'
      ).get(projectId, tag.node_name);
      // Do not `continue` here: for a composite tag this row is only the base
      // member. Its sibling members (e.g. the NIF_-prefixed one) may still be
      // unflagged, and they are derived inside the member loop below — skipping
      // the tag outright would leave them looking purely generated.
      if (existing) {
        await db.prepare(
          'UPDATE project_instances SET is_imported=true WHERE id=?'
        ).run(existing.id);
        instancesUpdated++;
      }
      const baseAlreadyExisted = !!existing;

      const composite = await resolveComposite(tag.assigned_cm_type);

      if (composite) {
        const { comp, members } = composite;
        const groupId = ++groupCounter;
        for (let mi = 0; mi < members.length; mi++) {
          const m = members[mi];
          const isProject = m.scope === 'project';
          // Project scope only changes whether a same-named instance is a
          // singleton to reuse (below) rather than a distinct sibling — the name
          // itself is built the same way as unit scope: prefix + tag name + suffix.
          // Empty prefix/suffix means the raw IO tag name (e.g. "IEMT_MTX_DNS") is
          // used directly, so different tags mapped to the same project-scope
          // composite still get distinct instances unless their names coincide.
          const instName = `${m.name_prefix || ''}${tag.node_name}${m.name_suffix || ''}`;
          // Skip project-scope members that already exist — but still mark them
          // imported, for the same reason as the base-name guard above.
          if (isProject) {
            const ex = await db.prepare(
              'SELECT id FROM project_instances WHERE project_id=? AND instance_name=?'
            ).get(projectId, instName);
            if (ex) {
              await db.prepare(
                'UPDATE project_instances SET is_imported=true WHERE id=?'
              ).run(ex.id);
              continue;
            }
          }

          // Apply hierarchy_folder rule from composite member definition
          // Members with hierarchy_folder get a subfolder (e.g. NIF member → CM/NIF)
          let memberFolderId = baseFolderId;
          if (m.hierarchy_folder) {
            memberFolderId = await ensureFolderPath(baseFolderId, m.hierarchy_folder);
          }

          // A derived member name (e.g. NIF_<tag>) can collide even when the base
          // tag name did not, so this needs its own check rather than relying on
          // the guard above.
          const exMember = await db.prepare(
            'SELECT id FROM project_instances WHERE project_id=? AND instance_name=?'
          ).get(projectId, instName);
          if (exMember) {
            await db.prepare(
              'UPDATE project_instances SET is_imported=true WHERE id=?'
            ).run(exMember.id);
            instancesUpdated++;
            continue;
          }

          const connections = getIOConnectionsForMember(composite, mi);
          await db.prepare(`
            INSERT INTO project_instances
              (project_id, cm_type, instance_name, sampling_time, user_project, hw_controller_id, folder_id, sort_order,
               composite_group_id, composite_id, member_idx, source, connections, is_imported)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          `).run(
            projectId,
            m.cm_type_name,
            instName,
            '1000',
            userProjectFor(tag.assignment),
            controllerIdFor(tag.assignment),
            memberFolderId,
            instSO++,
            groupId,
            comp.id,
            mi,
            'imported',
            JSON.stringify(connections),
            true
          );
          instancesCreated++;
        }
      } else if (!baseAlreadyExisted) {
        // Raw CM type (legacy / non-composite). Unlike a composite, the base name
        // IS the whole tag here — if it already existed it was flagged above and
        // there is nothing further to insert.
        await db.prepare(`
          INSERT INTO project_instances
            (project_id, cm_type, instance_name, sampling_time, user_project, hw_controller_id, folder_id, sort_order, source, connections, is_imported)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          projectId,
          tag.assigned_cm_type,
          tag.node_name,
          '1000',
          userProjectFor(tag.assignment),
          controllerIdFor(tag.assignment),
          baseFolderId,
          instSO++,
          'imported',
          JSON.stringify([]),
          true
        );
        instancesCreated++;
      }
    }

    // Mark import as promoted
    await db.prepare(`UPDATE io_imports SET status='promoted' WHERE id=?`).run(importId);
  })();

  return {
    folders: foldersCreated,
    instances: instancesCreated,
    instancesUpdated,
    // AS values with no matching controller. Those instances were still created
    // but have no controller, so the Instances grid flags them and generation
    // stays blocked until the user assigns one.
    unmatchedAs,
  };
}

/**
 * Dry-run of promoteToProject: computes what instances would be created/updated
 * without touching the DB. Returns a flat array of planned instance records.
 */
async function computePromotionPlan(db, importId, projectId) {
  const STATUS_RANK = { manual_override: 1, approved: 2, auto: 3 };
  const allCmRows = await db.prepare(`
    SELECT n.id AS node_id, n.name AS node_name, n.parent_id AS node_parent_id,
           t.assigned_cm_type, t.assignment_status, t.assignment, t.id AS tag_id
    FROM io_hierarchy_nodes n
    JOIN io_tags t ON t.hierarchy_node_id = n.id
    WHERE n.import_id = ?
      AND t.assignment_status IN ('auto','manual_override','approved')
      AND t.assigned_cm_type IS NOT NULL AND t.validation_status != 'error'
    ORDER BY t.id
  `).all(importId);

  const bestByNode = new Map();
  for (const row of allCmRows) {
    const existing = bestByNode.get(row.node_id);
    const rank = STATUS_RANK[row.assignment_status] ?? 99;
    const existingRank = existing ? (STATUS_RANK[existing.assignment_status] ?? 99) : 100;
    if (!existing || rank < existingRank) bestByNode.set(row.node_id, row);
  }
  const approvedTags = [...bestByNode.values()];

  const controllerRows = await db.prepare(
    `SELECT id, T16_Controller_TagName AS tag_name, user_project
       FROM hw_controllers WHERE project_id = ?`
  ).all(projectId);
  const controllerByAs = new Map(
    controllerRows
      .filter(c => c.tag_name)
      .map(c => [String(c.tag_name).trim().toUpperCase(), c])
  );
  const controllerFor = asgn => {
    const key = (asgn || '').trim().toUpperCase();
    return key ? (controllerByAs.get(key) ?? null) : null;
  };

  const compositeCache = new Map();
  async function resolveComposite(name) {
    if (compositeCache.has(name)) return compositeCache.get(name);
    const comp = await db.prepare('SELECT * FROM composite_cm_types WHERE name=? AND project_id=?').get(name, projectId);
    if (!comp) { compositeCache.set(name, null); return null; }
    const members = await db.prepare(
      'SELECT * FROM composite_cm_members WHERE composite_id=? ORDER BY sort_order, id'
    ).all(comp.id);
    let connRules = await db.prepare(
      'SELECT * FROM composite_cm_connections WHERE composite_id=? AND conn_type=? ORDER BY sort_order, id'
    ).all(comp.id, 'io_connection');
    connRules = connRules.map(c => {
      try {
        const meta = c.static_value ? JSON.parse(c.static_value) : {};
        return { ...c, ...meta };
      } catch (e) {
        return c;
      }
    });
    const result = { comp, members, ioConnections: connRules };
    compositeCache.set(name, result);
    return result;
  }

  function getIOConnectionsForMember(composite, memberIdx) {
    if (!composite || !composite.ioConnections) return [];
    const member = composite.members[memberIdx];
    if (!member) return [];
    return composite.ioConnections
      .filter(c => Number(c.to_member_idx) === Number(memberIdx))
      .map(c => ({
        target_block: c.block_name || '',
        target_pin: c.to_var_name || '',
        prefix: c.prefix || '',
        suffix: c.suffix || '',
        signal_type: c.dtype || c.signal_type || 'DI',
        required: c.required ? 1 : 0,
        childBlocks: (Array.isArray(c.childBlocks) ? c.childBlocks : []) || [],
      }));
  }

  const plan = [];
  const seenProjectScope = new Set();

  for (const tag of approvedTags) {
    const ctrl = controllerFor(tag.assignment);
    const composite = await resolveComposite(tag.assigned_cm_type);

    if (composite) {
      const { comp, members } = composite;
      for (let mi = 0; mi < members.length; mi++) {
        const m = members[mi];
        const isProject = m.scope === 'project';
        // Same name formula as unit scope — see promoteToProject for why the
        // cm_type_name fallback was removed.
        const instName = `${m.name_prefix || ''}${tag.node_name}${m.name_suffix || ''}`;

        if (isProject && seenProjectScope.has(instName)) continue;
        if (isProject) seenProjectScope.add(instName);

        const connections = getIOConnectionsForMember(composite, mi);
        plan.push({
          instanceName: instName,
          cmType: m.cm_type_name,
          hwControllerId: ctrl?.id ?? null,
          hwControllerTagName: ctrl?.tag_name ?? null,
          connections,
          compositeId: comp.id,
          memberIdx: mi,
          isProjectScope: isProject,
          parentNodeId: tag.node_parent_id,
          tagNodeName: tag.node_name,
        });
      }
    } else {
      plan.push({
        instanceName: tag.node_name,
        cmType: tag.assigned_cm_type,
        hwControllerId: ctrl?.id ?? null,
        hwControllerTagName: ctrl?.tag_name ?? null,
        connections: [],
        compositeId: null,
        memberIdx: null,
        isProjectScope: false,
        parentNodeId: tag.node_parent_id,
        tagNodeName: tag.node_name,
      });
    }
  }

  return plan;
}

module.exports = { buildHierarchy, loadHierarchyTree, promoteToProject, computePromotionPlan, VALID_LEVELS };
