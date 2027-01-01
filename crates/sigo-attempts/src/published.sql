-- What a report published on the Workspace (ADR-0132), as JSON: a copy on this computer of all that left
-- it. Empty for work that was reported before there were Delivery revisions.
ALTER TABLE attempt_workspace_evidence ADD COLUMN published TEXT;
