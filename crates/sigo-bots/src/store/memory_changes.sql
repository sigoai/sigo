-- Every change of a note in `MEMORY.md`, in order. The file holds the words that count; this says
-- where each note came from, what can be undone and what the owner had forgotten. A note that is in
-- the file and not here yet is taken in at the next start, so a file edited by hand loses nothing.
-- A conversation can be deleted while the note stays, so `conversation_id` is no foreign key.
CREATE TABLE bot_memory_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    before_words TEXT,
    after_words TEXT,
    removed_lines TEXT,
    below_line TEXT,
    conversation_id TEXT,
    turn_id TEXT,
    undoes TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (bot_id, id),
    CHECK (before_words IS NOT NULL OR after_words IS NOT NULL)
);
CREATE INDEX bot_memory_changes_turn_idx ON bot_memory_changes (bot_id, turn_id);

-- What a Bot remembered before this table existed is known from its receipts.
INSERT OR IGNORE INTO bot_memory_changes
    (bot_id, id, note_id, after_words, conversation_id, turn_id, created_at)
SELECT bot_id, json_extract(entry, '$.id'), json_extract(entry, '$.id'),
    trim(substr(json_extract(entry, '$.addedLine'), 3)), conversation_id, turn_id,
    COALESCE(json_extract(entry, '$.createdAt'), created_at)
FROM (
    SELECT item.bot_id, item.conversation_id, item.turn_id, item.created_at, item.seq,
        entries.key AS position, entries.value AS entry
    FROM bot_conversation_items AS item, json_each(
        CASE WHEN json_valid(item.payload_json) THEN item.payload_json ELSE '{}' END, '$.entries'
    ) AS entries
    WHERE item.kind = 'activity_summary' AND entries.type = 'object'
)
WHERE json_extract(entry, '$.kind') = 'memory_receipt'
    AND json_extract(entry, '$.id') IS NOT NULL
    AND json_extract(entry, '$.addedLine') LIKE '- %'
ORDER BY created_at, seq, position;

-- A receipt says what was there before and after, and no longer the words of the model about it.
UPDATE bot_conversation_items
SET payload_json = json_set(payload_json, '$.entries', json((
    SELECT json_group_array(json(entry)) FROM (
        SELECT CASE
            WHEN entries.type != 'object' THEN json_quote(entries.value)
            WHEN json_extract(entries.value, '$.kind') = 'memory_receipt'
                AND json_extract(entries.value, '$.addedLine') IS NOT NULL
            THEN json_object(
                'kind', 'memory_receipt',
                'id', json_extract(entries.value, '$.id'),
                'after', CASE WHEN json_extract(entries.value, '$.addedLine') LIKE '- %'
                    THEN substr(json_extract(entries.value, '$.addedLine'), 3)
                    ELSE json_extract(entries.value, '$.addedLine') END,
                'createdAt', json_extract(entries.value, '$.createdAt'))
            ELSE entries.value END AS entry
        FROM json_each(bot_conversation_items.payload_json, '$.entries') AS entries
        ORDER BY entries.key
    )
)))
WHERE kind = 'activity_summary' AND instr(payload_json, '"memory_receipt"') > 0
    AND json_valid(payload_json);

-- The search finds no note in what the tool said when it wrote it, or a forgotten one comes back.
DELETE FROM bot_tool_summaries WHERE tool_name = 'bot_update_memory';
