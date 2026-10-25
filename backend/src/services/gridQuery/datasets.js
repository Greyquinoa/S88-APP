// src/services/gridQuery/datasets.js — server-side allowlist of what the grid
// endpoint may read. Client-supplied column ids are looked up here and NEVER
// interpolated into SQL; only the `expr` strings below (trusted, static) are.
'use strict';

// Numeric view of a text column: non-numeric text becomes NULL instead of an
// error. No question mark in the pattern — db.js rewrites every one of them
// into a $n placeholder.
const NUM_TEXT = (c) =>
  `(CASE WHEN ${c} ~ '^[[:space:]]*[0-9]+(\\.[0-9]+){0,1}[[:space:]]*$' THEN ${c}::numeric END)`;

const DATASETS = {
  instances: {
    // project_instances is aliased pi. Joins are only added when needed.
    from: 'project_instances pi',
    projectColumn: 'pi.project_id',
    joins: {
      c: 'LEFT JOIN hw_controllers c ON c.id = pi.hw_controller_id',
      f: 'LEFT JOIN project_hierarchy_folders f ON f.id = pi.folder_id',
    },
    tiebreaker: 'pi.id',
    // type: text | number | boolean | date. quick: takes part in quick-filter.
    // notNull: column is NOT NULL in the table, so ORDER BY can skip NULLS LAST
    // and use an index scan in either direction.
    columns: {
      id:               { expr: 'pi.id',                      type: 'number', notNull: true },
      cmType:           { expr: 'pi.cm_type',                 type: 'text', quick: true, notNull: true },
      instanceName:     { expr: 'pi.instance_name',           type: 'text', quick: true, notNull: true },
      samplingTime:     { expr: NUM_TEXT('pi.sampling_time'), type: 'number' },
      userProject:      { expr: 'pi.user_project',            type: 'text', quick: true },
      folderId:         { expr: 'pi.folder_id',               type: 'number' },
      folderName:       { expr: 'f.name',                     type: 'text', quick: true, join: 'f' },
      hwControllerId:   { expr: 'pi.hw_controller_id',        type: 'number' },
      controllerName:   { expr: 'c.t16_controller_tagname',   type: 'text', quick: true, join: 'c' },
      source:           { expr: 'pi.source',                  type: 'text', quick: true, notNull: true },
      isImported:       { expr: 'pi.is_imported',             type: 'boolean', notNull: true },
      isGenerated:      { expr: 'pi.is_generated',            type: 'boolean', notNull: true },
      reconStatus:      { expr: 'pi.reconciliation_status',   type: 'text', quick: true, notNull: true },
      compositeId:      { expr: 'pi.composite_id',            type: 'number' },
      acceptedBy:       { expr: 'pi.accepted_by',             type: 'text' },
      acceptedAt:       { expr: 'pi.accepted_at',             type: 'date' },
      lastReconciledAt: { expr: 'pi.last_reconciled_at',      type: 'date' },
    },
    defaultSort: [{ colId: 'id', sort: 'asc' }],
  },
};

module.exports = { DATASETS };
