-- Indexes for the grid query endpoint on project_instances.
-- Additive only: no existing table or column is changed.
-- (CREATE INDEX takes a write lock on the table while it builds. Fine for the
--  current data size; at millions of rows run it off-hours.)

-- Needed for fast case-insensitive "contains" (ILIKE '%x%') searches.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Name sort / paging inside one project, with id as the stable tiebreaker.
CREATE INDEX IF NOT EXISTS idx_pi_proj_name ON project_instances (project_id, instance_name, id);

-- Same, by type.
CREATE INDEX IF NOT EXISTS idx_pi_proj_type ON project_instances (project_id, cm_type, id);

-- Trigram index: text "contains" filter and quick filter on the name.
CREATE INDEX IF NOT EXISTS idx_pi_name_trgm ON project_instances USING gin (instance_name gin_trgm_ops);

-- Numeric view of sampling_time (text column) used by the grid's Sample MS
-- sort/filter. The expression must match services/gridQuery/datasets.js NUM_TEXT.
CREATE INDEX IF NOT EXISTS idx_pi_proj_sampling_num ON project_instances (
  project_id,
  (CASE WHEN sampling_time ~ '^[[:space:]]*[0-9]+(\.[0-9]+){0,1}[[:space:]]*$' THEN sampling_time::numeric END),
  id
);
