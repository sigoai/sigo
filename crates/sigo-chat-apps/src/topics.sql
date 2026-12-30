-- A topic of the owner's direct chat is a Side conversation (ADR-0116). `chat_thread` is the chat
-- app's own thread and `conversation_id` the conversation in Bots that a message there goes to. The
-- first message of a topic opens that conversation, and so does the next one after it was deleted.
CREATE TABLE chatapp_topics (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    chat_thread TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    PRIMARY KEY (account_id, owner, chat_thread)
);

-- A reply goes where its turn was spoken to: into this topic, under this message. Without them it
-- is a message of the direct chat.
ALTER TABLE chatapp_replies ADD COLUMN chat_thread TEXT;
ALTER TABLE chatapp_replies ADD COLUMN answers TEXT;

-- Every part of a reply that reached the direct chat is a return address now, as the parts of a
-- Routine report were: a message that quotes it goes to the conversation that it came from.
ALTER TABLE chatapp_routine_reports RENAME TO chatapp_sent_parts;
DROP INDEX chatapp_reports_by_turn;
CREATE INDEX chatapp_sent_parts_by_turn ON chatapp_sent_parts(turn_id);
