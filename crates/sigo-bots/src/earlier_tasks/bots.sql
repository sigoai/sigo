
-- Both levels from before ADR-0103 let the Bot answer. SQLite cannot change a default in place.
ALTER TABLE bot_bots ADD COLUMN answering TEXT NOT NULL DEFAULT 'answer_for_me';

UPDATE bot_bots SET answering = CASE
    WHEN autonomy_level IN ('answer_for_me', 'routine_questions', 'all_except_guardrails')
        THEN 'answer_for_me'
    ELSE 'ask_everything' END;

ALTER TABLE bot_bots DROP COLUMN autonomy_level;
ALTER TABLE bot_bots RENAME COLUMN answering TO autonomy_level;

-- Sigo wakes the Bot for a long Attempt and stops nothing (ADR-0104).
UPDATE bot_bots SET guardrails_json = (
    SELECT json_group_array(json(rule)) FROM (
        SELECT json_remove(value, '$.maxDurationMs') AS rule FROM json_each(guardrails_json)
        WHERE COALESCE(json_extract(value, '$.id'), '') != 'max_run_duration' ORDER BY key))
WHERE CASE WHEN json_valid(guardrails_json) THEN json_type(guardrails_json) = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(guardrails_json) WHERE type != 'object') END;

DROP TABLE bot_delivery_proofs;
DROP TABLE bot_delegated_answers;
DROP TABLE bot_runs;
DROP TABLE bot_tasks;

-- Only the old Tasks had numbers.
ALTER TABLE bot_bots DROP COLUMN next_task_number;
