-- Who has spoken to the Bot in a thread of the chat app, and so goes on there without a mention
-- (ADR-0119).
CREATE TABLE chatapp_thread_people (
    group_id TEXT NOT NULL REFERENCES chatapp_groups(id) ON DELETE CASCADE,
    chat_thread TEXT NOT NULL,
    person TEXT NOT NULL,
    PRIMARY KEY (group_id, chat_thread, person)
);

-- Until now a group message was stored only when it was for the Bot.
UPDATE chatapp_events SET work = json_set(work, '$.mentioned', json('true'))
    WHERE json_extract(work, '$.kind') = 'group';
