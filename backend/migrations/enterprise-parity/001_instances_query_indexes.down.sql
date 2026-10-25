-- Reverts 001. The pg_trgm extension is intentionally left installed: other
-- objects may depend on it and dropping it is not needed to undo this change.
DROP INDEX IF EXISTS idx_pi_proj_sampling_num;
DROP INDEX IF EXISTS idx_pi_name_trgm;
DROP INDEX IF EXISTS idx_pi_proj_type;
DROP INDEX IF EXISTS idx_pi_proj_name;
