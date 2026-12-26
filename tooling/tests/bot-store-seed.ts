import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function botStore(stateDirectory: string): DatabaseSync {
  const store = new DatabaseSync(join(stateDirectory, "bots.sqlite"));
  store.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
  return store;
}

/**
 * Writes a Task as releases before Local Tasks stored it. Nothing makes one any more, but Sigo still
 * shows those of an earlier release until SIGO-1330 moves them.
 */
export function seedEarlierTask(
  stateDirectory: string,
  task: {
    readonly botId: string;
    readonly title: string;
    readonly acceptanceCriteria?: readonly string[];
    readonly status?: "planned" | "in_progress" | "done";
  },
): { readonly id: string } {
  using store = botStore(stateDirectory);
  const id = `task_${randomUUID()}`;
  const now = Date.now();
  const status = task.status ?? "planned";
  const criteria = (task.acceptanceCriteria ?? []).map((text, index) => ({
    id: `ac_${index + 1}`,
    text,
    status: "pending",
  }));
  store
    .prepare(
      `INSERT INTO bot_tasks
         (id, bot_id, number, title, source, acceptance_criteria_json, status, read, created_at,
          updated_at, completed_at)
       SELECT ?1, ?2, COALESCE(MAX(number), 0) + 1, ?3, 'Created in session', ?4, ?5, 1, ?6, ?6, ?7
       FROM bot_tasks WHERE bot_id = ?2`,
    )
    .run(
      id,
      task.botId,
      task.title,
      JSON.stringify(criteria),
      status,
      now,
      status === "done" ? now : null,
    );
  return { id };
}

/** Writes a Local Task whose first result waits for the owner. */
export function seedPresentedTask(
  stateDirectory: string,
  task: { readonly botId: string; readonly title: string; readonly summary: string },
): { readonly id: string } {
  using store = botStore(stateDirectory);
  const id = randomUUID();
  const attempt = randomUUID();
  const now = Date.now();
  const insert = (sql: string, ...values: (string | number)[]) => store.prepare(sql).run(...values);
  store.exec("BEGIN IMMEDIATE");
  insert(
    `INSERT INTO task_tasks (id, created_by_bot, requirements_version, presented_revision, outcome,
       created_at, updated_at) VALUES (?1, ?2, 1, 1, 'open', ?3, ?3)`,
    id,
    task.botId,
    now,
  );
  insert("INSERT INTO task_requirements VALUES (?, 1, ?, '', ?)", id, task.title, now);
  insert("INSERT INTO bot_task_work VALUES (?1, ?2, ?3, ?3)", id, task.botId, now);
  insert(
    `INSERT INTO bot_attempts (id, task_id, position, terminal, origin, requirements_version, status,
       ending, created_at, started_at, ended_at)
     VALUES (?1, ?2, 0, ?3, '"dispatched"', 1, 'ended', ?4, ?5, ?5, ?5)`,
    attempt,
    id,
    JSON.stringify({ bot: attempt }),
    JSON.stringify({ delivered: attempt }),
    now,
  );
  insert(
    `INSERT INTO bot_delivery_evidence (id, attempt_id, summary, captured_at, changes)
     VALUES (?1, ?1, ?2, ?3, '"no_repository"')`,
    attempt,
    task.summary,
    now,
  );
  insert(
    `INSERT INTO bot_delivery_revisions (task_id, number, attempt_id, review, presented_at)
     VALUES (?, 1, ?, '"open"', ?)`,
    id,
    attempt,
    now,
  );
  store.exec("COMMIT");
  return { id };
}
