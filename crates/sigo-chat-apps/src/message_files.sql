-- A stored message names its files (ADR-0124). None that waits now has any.
UPDATE chatapp_events SET work = json_set(work, '$.files', json('[]'))
WHERE work IS NOT NULL AND json_extract(work, '$.kind') = 'direct';

UPDATE chatapp_events SET work = json_set(work, '$.quote.files', json('[]'))
WHERE work IS NOT NULL AND json_extract(work, '$.kind') = 'direct'
  AND json_type(work, '$.quote') = 'object';

UPDATE chatapp_events
SET work = json_set(work, '$.message.files', json('[]'), '$.message.quotedFiles', json('[]'))
WHERE work IS NOT NULL AND json_extract(work, '$.kind') = 'group';

-- What a group had the computer download, also when nothing of it was kept or no turn began. Rows are
-- needed for an hour and do not travel with the Bot.
CREATE TABLE chatapp_group_files (
    group_id TEXT NOT NULL REFERENCES chatapp_groups(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    files INTEGER NOT NULL,
    created INTEGER NOT NULL,
    PRIMARY KEY (group_id, event)
);
