-- What the tools of a Bot gave back, short enough to keep and to search (ADR-0133). The receipt in
-- `bot_tool_idempotency` stays the record of the call. Only conversations with the owner have rows.
CREATE TABLE bot_tool_summaries (
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 2000),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, call_id),
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);

-- The results so far, cut as `turns/store/searching.rs` cuts a new one. A receipt that cannot be
-- read is left out.
INSERT INTO bot_tool_summaries
    (bot_id, conversation_id, call_id, turn_id, tool_name, summary, created_at)
SELECT bot_id, conversation_id, pi_tool_call_id, turn_id, tool_name,
    CASE WHEN length(result) <= 2000 THEN result
        ELSE substr(result, 1, 1500) || char(10) || '[...]' || char(10) || substr(result, -490) END,
    updated_at
FROM (
    SELECT t.*, CASE WHEN json_valid(t.result_json)
        THEN CAST(json_extract(t.result_json, '$.text') AS TEXT) END AS result
    FROM bot_tool_idempotency t
    JOIN bot_conversations c ON c.id = t.conversation_id AND c.kind = 'owner'
    WHERE t.status = 'committed' AND t.tool_name NOT IN (
        'bot_read_conversations', 'routine_read_reports', 'bot_read_attachment',
        'bot_read_materials', 'read_skill', 'connectors_search_tools', 'bot_name_conversation')
)
WHERE trim(result) <> '';
