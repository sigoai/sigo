-- A stored message names its files (ADR-0123). None that waits now has any.
UPDATE chatapp_events SET work = json_set(work, '$.files', json('[]'))
WHERE work IS NOT NULL AND json_extract(work, '$.kind') = 'direct';

UPDATE chatapp_events SET work = json_set(work, '$.quote.files', json('[]'))
WHERE work IS NOT NULL AND json_extract(work, '$.kind') = 'direct'
  AND json_type(work, '$.quote') = 'object';

UPDATE chatapp_events
SET work = json_set(work, '$.message.files', json('[]'), '$.message.quotedFiles', json('[]'))
WHERE work IS NOT NULL AND json_extract(work, '$.kind') = 'group';
