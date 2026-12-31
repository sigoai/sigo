-- Why a Bot answered a Request as it did, or passed it to its owner.
ALTER TABLE attempt_asked ADD COLUMN reason TEXT;
