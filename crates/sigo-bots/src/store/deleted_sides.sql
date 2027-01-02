-- The Side conversations that the owner deleted. A first message whose answer was lost is sent again, and
-- must not open its conversation a second time.
CREATE TABLE bot_deleted_sides (
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    opened_by_operation TEXT NOT NULL,
    PRIMARY KEY (bot_id, conversation_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX bot_deleted_sides_operation_idx
    ON bot_deleted_sides (bot_id, opened_by_operation);

-- The messages of a turn, of an item and those that a device holds are looked up with each message that is
-- sent. Without these each look reads every stored tool result.
CREATE INDEX bot_turn_messages_of_turn_idx ON bot_turn_messages (turn_id, seq);
CREATE INDEX bot_turn_messages_item_idx
    ON bot_turn_messages (conversation_id, item_id) WHERE item_id IS NOT NULL;
CREATE INDEX bot_turn_messages_editing_idx
    ON bot_turn_messages (editing_until) WHERE editing_until IS NOT NULL;
