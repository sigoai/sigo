ALTER TABLE bot_turns ADD COLUMN model_retry INTEGER CHECK (model_retry IN (0, 1));
