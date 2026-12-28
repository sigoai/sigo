-- Whether a turn answers (ADR-0119). Every earlier turn was started by words for the Bot.
ALTER TABLE bot_turns ADD COLUMN reply TEXT NOT NULL DEFAULT 'always'
    CHECK (reply IN ('always', 'undecided', 'reply', 'silent'));
