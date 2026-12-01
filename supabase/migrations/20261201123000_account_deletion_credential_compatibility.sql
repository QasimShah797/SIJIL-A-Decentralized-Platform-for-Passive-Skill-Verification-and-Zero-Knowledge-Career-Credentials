-- The account-deletion function clears this reference when retaining a
-- revoked credential. Older databases may lack the optional version column.
ALTER TABLE public.credentials ADD COLUMN IF NOT EXISTS competency_version_id uuid;
