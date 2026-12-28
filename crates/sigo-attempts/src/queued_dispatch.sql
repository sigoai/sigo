-- Before handover, every queued launch selected its agent from the current Bot.
UPDATE attempt_effects
SET effect = json_set(effect, '$.start_terminal.dispatch', 'assignee')
WHERE json_type(effect, '$.start_terminal') = 'object';
