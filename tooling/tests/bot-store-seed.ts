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

interface SeededWork {
  readonly botId: string;
  readonly title: string;
  readonly description?: string;
}

/** Writes a Local Task with one Attempt that ended, and gives the Attempt to `more` in the same transaction. */
function seedEndedAttempt(
  stateDirectory: string,
  work: SeededWork,
  attemptRow: { readonly ending: (attempt: string) => unknown; readonly failureQuestion?: "open" },
  more: (
    insert: (sql: string, ...values: (string | number)[]) => void,
    id: string,
    attempt: string,
  ) => void,
): { readonly id: string } {
  using store = botStore(stateDirectory);
  const id = randomUUID();
  const attempt = randomUUID();
  const now = Date.now();
  const insert = (sql: string, ...values: (string | number)[]) => {
    store.prepare(sql).run(...values);
  };
  store.exec("BEGIN IMMEDIATE");
  insert(
    `INSERT INTO task_tasks (id, created_by_bot, requirements_version, presented_revision, outcome,
       created_at, updated_at) VALUES (?1, ?2, 1, 1, 'open', ?3, ?3)`,
    id,
    work.botId,
    now,
  );
  insert(
    "INSERT INTO task_requirements VALUES (?, 1, ?, ?, ?)",
    id,
    work.title,
    work.description ?? "",
    now,
  );
  insert("INSERT INTO bot_task_work VALUES (?1, ?2, ?3, ?3)", id, work.botId, now);
  insert(
    `INSERT INTO bot_attempts (id, task_id, position, terminal, origin, requirements_version, status,
       ending, created_at, started_at, ended_at)
     VALUES (?1, ?2, 0, ?3, '"dispatched"', 1, 'ended', ?4, ?5, ?5, ?5)`,
    attempt,
    id,
    JSON.stringify({ bot: attempt }),
    JSON.stringify(attemptRow.ending(attempt)),
    now,
  );
  if (attemptRow.failureQuestion)
    insert(
      "UPDATE bot_attempts SET failure_question = ? WHERE id = ?",
      attemptRow.failureQuestion,
      attempt,
    );
  more(insert, id, attempt);
  store.exec("COMMIT");
  return { id };
}

/** A repository with one changed file, as Sigo records the start and the end of the work. */
export interface SeededChange {
  readonly repository: string;
  readonly base: string;
  readonly end: string;
  readonly tree: string;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

/** Writes a Local Task whose first result waits for the owner. */
export function seedPresentedTask(
  stateDirectory: string,
  task: SeededWork & {
    readonly summary: string;
    /** Without it the work was in no repository. */
    readonly change?: SeededChange;
    /** What the Bot found for each item of the checklist. */
    readonly checks?: readonly { readonly item: string; readonly shownBy?: string }[];
  },
): { readonly id: string } {
  const { change } = task;
  const changes = change
    ? {
        captured: {
          base: change.base,
          end: {
            repository: change.repository,
            commit: change.end,
            tree: change.tree,
            head: change.end,
            left_out: [],
          },
          files: [
            {
              path: change.path,
              previous_path: null,
              kind: "modified",
              lines: [change.added, change.removed],
            },
          ],
          total_files: 1,
          added: change.added,
          removed: change.removed,
        },
      }
    : "no_repository";
  const checks = (task.checks ?? []).map(({ item, shownBy }) => ({
    item,
    finding: shownBy ? { met: { basis: { file: shownBy } } } : "not_verified",
    note: "",
  }));
  return seedEndedAttempt(
    stateDirectory,
    task,
    { ending: (attempt) => ({ delivered: attempt }) },
    (insert, id, attempt) => {
      insert(
        `INSERT INTO bot_delivery_evidence (id, attempt_id, summary, captured_at, changes, checks)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5)`,
        attempt,
        task.summary,
        Date.now(),
        JSON.stringify(changes),
        JSON.stringify(checks),
      );
      insert(
        `INSERT INTO bot_delivery_revisions (task_id, number, attempt_id, review, presented_at)
         VALUES (?, 1, ?, '"open"', ?)`,
        id,
        attempt,
        Date.now(),
      );
    },
  );
}

/** Writes a Local Task whose agent gave up, which asks the owner how to go on. */
export function seedFailedTask(
  stateDirectory: string,
  task: SeededWork & { readonly said: string },
): { readonly id: string } {
  return seedEndedAttempt(
    stateDirectory,
    task,
    { ending: () => ({ gave_up: { summary: task.said } }), failureQuestion: "open" },
    () => undefined,
  );
}
