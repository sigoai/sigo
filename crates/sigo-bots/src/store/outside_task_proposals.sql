ALTER TABLE bot_task_work ADD COLUMN proposal_id TEXT REFERENCES bot_decision_cards(id);
CREATE UNIQUE INDEX bot_task_work_proposal_idx ON bot_task_work (proposal_id) WHERE proposal_id IS NOT NULL;

CREATE TABLE bot_proposal_lines (
    card_id TEXT NOT NULL REFERENCES bot_decision_cards(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 3),
    kind TEXT NOT NULL CHECK (kind IN ('asked', 'started', 'delivered', 'failed', 'canceled')),
    pr_url TEXT,
    acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0, 1)),
    PRIMARY KEY (card_id, position)
);
