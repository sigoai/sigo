-- A message of the owner that came while another turn of its conversation ran. It waits in a turn of
-- its own, which names that other one here.
ALTER TABLE bot_turns ADD COLUMN during_turn_id TEXT;
-- How far it got into that turn: `sent` to the program of its model, which has not confirmed it, or
-- `taken`, and then its words belong to that turn and its own is over.
ALTER TABLE bot_turns ADD COLUMN joined TEXT CHECK (joined IN ('sent', 'taken'));
