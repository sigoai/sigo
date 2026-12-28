//! The one conversion of Bot tasks, runs, proofs and delegated answers from before ADR-0103 into
//! **Local Tasks** and **Attempts**. The migration of `bots.sqlite` and the import of an older cloud
//! snapshot both run it.

use rusqlite::{Connection, params};
use serde_json::Value;
use sigo_types::id::BotId;

const CONVERT: &str = include_str!("earlier_tasks/convert.sql");

/// Migration 11 of the `bots` namespace. It writes the `task_` tables of `sigo-tasks` too, so those
/// come first.
pub(crate) const MOVE_TO_LOCAL_TASKS: &str = concat!(
    include_str!("earlier_tasks/create.sql"),
    include_str!("earlier_tasks/convert.sql"),
    include_str!("earlier_tasks/bots.sql"),
);

/// The tables of the last release, as far as a cloud snapshot fills them. It has no runs.
const SNAPSHOT_TABLES: &str = "
CREATE TEMP TABLE bot_tasks (id, bot_id, number, title, source, acceptance_criteria_json, status,
    waiting_reason, attempt_count, retry_count, max_retries, active_core_id,
    active_terminal_address, active_space_id, pr_url, pr_label, read, created_at, updated_at,
    completed_at);
CREATE TEMP TABLE bot_runs (id, task_id, bot_id, attempt, status, core_id, terminal_address,
    space_id, worktree_path, repo_root, branch, command, started_at, finished_at, exit_summary,
    last_prompt_key);
CREATE TEMP TABLE bot_delegated_answers (id, bot_id, task_id, task_number, run_id, question, answer,
    policy_reason, corrected, correction_text, corrected_at, created_at);
CREATE TEMP TABLE bot_delivery_proofs (id, bot_id, task_id, task_number, run_id, card_id, title,
    elapsed_ms, additions, deletions, summary_json, criteria_json, checks_json, media_json,
    preview_json, files_json, total_files, pr_url, pr_label, terminal_core_id, terminal_address,
    terminal_space_id, created_at, updated_at);
";

const DROP_SNAPSHOT_TABLES: &str = "
DROP TABLE temp.bot_tasks;
DROP TABLE temp.bot_runs;
DROP TABLE temp.bot_delegated_answers;
DROP TABLE temp.bot_delivery_proofs;
";

/// What a cloud snapshot from before ADR-0103 holds of the work of a Bot, each as it was sent.
pub(crate) struct SnapshotWork<'a> {
    pub(crate) tasks: &'a [Value],
    pub(crate) answers: &'a [Value],
    pub(crate) results: &'a [Value],
}

/// Turns the work in a snapshot into Local Tasks of `bot`, whose row and cards are stored.
pub(crate) fn import(
    conn: &Connection,
    bot: &BotId,
    work: &SnapshotWork<'_>,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute_batch(SNAPSHOT_TABLES)?;
    for task in work.tasks {
        conn.execute(
            "INSERT INTO temp.bot_tasks (id, bot_id, number, title, source, acceptance_criteria_json,
                status, waiting_reason, attempt_count, retry_count, max_retries, pr_url, pr_label,
                read, created_at, updated_at, completed_at)
             SELECT task ->> 'id', ?2, COALESCE(task ->> 'number', 1),
                COALESCE(task ->> 'title', ''), COALESCE(task ->> 'source', 'conversation'),
                COALESCE(task -> 'acceptanceCriteria', '[]'), COALESCE(task ->> 'status', 'planned'),
                task ->> 'waitingReason', COALESCE(task ->> 'attemptCount', 0),
                COALESCE(task ->> 'retryCount', 0), COALESCE(task ->> 'maxRetries', 2),
                task ->> 'prUrl', task ->> 'prLabel', COALESCE(task ->> 'read', 0),
                COALESCE(task ->> 'createdAt', ?3), COALESCE(task ->> 'updatedAt', ?3),
                task ->> 'completedAt'
             FROM (SELECT ?1 AS task)",
            params![task.to_string(), bot.as_str(), now_ms],
        )?;
    }
    for answer in work.answers {
        conn.execute(
            "INSERT INTO temp.bot_delegated_answers
             SELECT answer ->> 'id', ?2, answer ->> 'taskId', COALESCE(answer ->> 'taskNumber', 1),
                answer ->> 'runId', COALESCE(answer ->> 'question', ''),
                COALESCE(answer ->> 'answer', ''), COALESCE(answer ->> 'policyReason', ''),
                COALESCE(answer ->> 'corrected', 0), answer ->> 'correctionText',
                answer ->> 'correctedAt', COALESCE(answer ->> 'createdAt', ?3)
             FROM (SELECT ?1 AS answer)",
            params![answer.to_string(), bot.as_str(), now_ms],
        )?;
    }
    for result in work.results {
        conn.execute(
            "INSERT INTO temp.bot_delivery_proofs
             SELECT result ->> 'id', ?2, result ->> 'taskId', COALESCE(result ->> 'taskNumber', 1),
                result ->> 'runId', result ->> 'cardId', COALESCE(result ->> 'title', ''),
                COALESCE(result ->> 'elapsedMs', 0), COALESCE(result ->> 'additions', 0),
                COALESCE(result ->> 'deletions', 0), COALESCE(result -> 'summary', '[]'),
                COALESCE(result -> 'criteria', '[]'), COALESCE(result -> 'checks', '[]'),
                COALESCE(result -> 'media', '[]'), COALESCE(result -> 'preview', 'null'),
                COALESCE(result -> 'files', '[]'), COALESCE(result ->> 'totalFiles', 0),
                result ->> 'prUrl', result ->> 'prLabel', NULL, NULL, NULL,
                COALESCE(result ->> 'createdAt', ?3), COALESCE(result ->> 'updatedAt', ?3)
             FROM (SELECT ?1 AS result)",
            params![result.to_string(), bot.as_str(), now_ms],
        )?;
    }
    // Migration 11 is immutable. Stage its work roots and deliveries in temporary tables,
    // then transfer them to the current schema before the imported work becomes visible.
    conn.execute_batch("
        CREATE TEMP TABLE bot_task_work (task_id, bot_id, created_at, updated_at);

        CREATE TEMP TABLE bot_delivery_evidence (id, attempt_id, summary, captured_at, changes, commands, checks);
        CREATE TEMP TABLE bot_delivery_revisions (task_id, number, attempt_id, review, presented_at, answered_at);
        CREATE TEMP TABLE bot_delivery_patches (attempt_id, path, patch);
        CREATE TEMP TABLE bot_delivery_previews (attempt_id, preview);
    ")?;
    // The main work roots must exist before the first Attempt references them.
    let (roots, attempts) = CONVERT
        .split_once("INSERT INTO bot_attempts")
        .ok_or(rusqlite::Error::InvalidQuery)?;
    conn.execute_batch(roots)?;
    conn.execute_batch(
        "
        UPDATE task_tasks SET assignee_bot = work.bot_id
        FROM temp.bot_task_work work WHERE task_tasks.id = work.task_id;
        INSERT INTO main.attempt_work (task_id, created_at, updated_at)
        SELECT task_id, created_at, updated_at FROM temp.bot_task_work;
    ",
    )?;
    // The published migration materializes the original role names. Snapshot imports
    // write directly into the current schema, including the author of delegated answers.
    let attempts = attempts
        .replace("bot_attempts", "attempt_history")
        .replace("bot_task_terminals", "attempt_terminals")
        .replace("bot_attempt_effects", "attempt_effects")
        .replace("bot_attempt_launches", "attempt_launches")
        .replace("bot_attempt_baselines", "attempt_baselines")
        .replace("bot_attempt_feedback", "attempt_feedback")
        .replace("bot_attempt_asked", "attempt_asked")
        .replace("bot_attempt_requests", "attempt_requests")
        .replace("attempt_id, 'bot',", "attempt_id, 'supervisor',")
        .replace(
            "request.asked_of != 'bot'",
            "request.asked_of != 'supervisor'",
        )
        .replace("json_object('wake_bot',", "json_object('wake_supervisor',");
    conn.execute_batch(&format!("INSERT INTO attempt_history{attempts}"))?;
    conn.execute(
        "UPDATE attempt_asked SET answered_by_bot = ?1
         WHERE task_id IN (SELECT task_id FROM temp.bot_task_work)",
        [bot.as_str()],
    )?;
    conn.execute_batch("DROP TABLE temp.bot_task_work;")?;
    conn.execute_batch(
        &include_str!("store/move_deliveries.sql").replace("bot_attempts", "attempt_history"),
    )?;
    conn.execute_batch(DROP_SNAPSHOT_TABLES)
}

/// The level that a Bot from before ADR-0103 has now. Both old ones let the Bot answer.
pub(crate) fn autonomy_level(earlier: &str) -> &'static str {
    match earlier {
        "answer_for_me" | "routine_questions" | "all_except_guardrails" => "answer_for_me",
        _ => "ask_everything",
    }
}

/// Takes the time limit out of the Guardrails of a snapshot, as the migration does.
pub(crate) fn without_time_limit(guardrails: &Value) -> Value {
    let Value::Array(rules) = guardrails else {
        return guardrails.clone();
    };
    let kept = rules.iter().filter(|rule| rule["id"] != "max_run_duration");
    kept.map(|rule| {
        let mut rule = rule.clone();
        if let Some(rule) = rule.as_object_mut() {
            rule.remove("maxDurationMs");
        }
        rule
    })
    .collect()
}

/// `SOUL.md` without the time limit that Sigo wrote into every new one, or `None` when the text of
/// that section is not Sigo's own any more. Nothing stops an agent after two hours (ADR-0104).
pub(crate) fn soul_without_time_limit(soul: &str) -> Option<String> {
    const WRITTEN: &str = "## Default Guardrails\n\n\
        - Merging to main requires explicit human approval.\n\
        - Pause on login, 2FA, or credential prompts.\n";
    const LIMIT: &str = "- Limit each single coding session to at most 2 hours.";
    let start = soul.find(&format!("{WRITTEN}{LIMIT}"))?;
    let (before, rest) = soul.split_at(start + WRITTEN.len());
    let after = &rest[LIMIT.len()..];
    let after = match after.strip_prefix('\n') {
        Some(after) => after,
        None if after.is_empty() => "",
        None => return None,
    };
    let starts_line = start == 0 || soul[..start].ends_with('\n');
    // Another item below it: the owner wrote on in this list.
    let ends_list = after.is_empty() || after.starts_with('\n');
    (starts_line && ends_list).then(|| format!("{before}{after}"))
}

#[cfg(test)]
mod tests;
