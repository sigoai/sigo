import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function botStore(stateDirectory: string): DatabaseSync {
  const store = new DatabaseSync(join(stateDirectory, "bots.sqlite"));
  store.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
  return store;
}

interface SeededWork {
  readonly botId: string;
  readonly title: string;
  readonly description?: string;
}

interface SeededTask {
  readonly id: string;
  readonly attemptId: string;
}

/** Writes a Local Task with one Attempt, and gives the Attempt to `more` in the same transaction. */
function seedAttempt(
  stateDirectory: string,
  work: SeededWork,
  attemptRow: {
    /** Without it the agent still works. */
    readonly ending?: (attempt: string) => unknown;
    readonly presentedRevision?: 1;
    readonly failureQuestion?: "open";
  },
  more: (
    insert: (sql: string, ...values: (string | number | null)[]) => void,
    id: string,
    attempt: string,
  ) => void,
): SeededTask {
  using store = botStore(stateDirectory);
  const id = randomUUID();
  const attempt = randomUUID();
  const now = Date.now();
  const insert = (sql: string, ...values: (string | number | null)[]) => {
    store.prepare(sql).run(...values);
  };
  store.exec("BEGIN IMMEDIATE");
  insert(
    `INSERT INTO task_tasks (id, created_by_bot, requirements_version, presented_revision, outcome,
       created_at, updated_at) VALUES (?1, ?2, 1, ?4, 'open', ?3, ?3)`,
    id,
    work.botId,
    now,
    attemptRow.presentedRevision ?? null,
  );
  insert(
    "INSERT INTO task_requirements VALUES (?, 1, ?, ?, ?)",
    id,
    work.title,
    work.description ?? "",
    now,
  );
  insert(
    "INSERT INTO bot_task_work (task_id, bot_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
    id,
    work.botId,
    now,
  );
  insert(
    `INSERT INTO bot_attempts (id, task_id, position, terminal, origin, requirements_version, status,
       ending, created_at, started_at, ended_at)
     VALUES (?1, ?2, 0, ?3, '"dispatched"', 1, ?6, ?4, ?5, ?5, ?7)`,
    attempt,
    id,
    JSON.stringify({ bot: attempt }),
    attemptRow.ending ? JSON.stringify(attemptRow.ending(attempt)) : null,
    now,
    attemptRow.ending ? "ended" : "running",
    attemptRow.ending ? now : null,
  );
  if (attemptRow.failureQuestion)
    insert(
      "UPDATE bot_attempts SET failure_question = ? WHERE id = ?",
      attemptRow.failureQuestion,
      attempt,
    );
  more(insert, id, attempt);
  store.exec("COMMIT");
  return { id, attemptId: attempt };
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
    /** A site to look at, which only results of releases before Local Tasks came with. */
    readonly preview?: {
      readonly state: "ready" | "asleep";
      readonly title: string;
      readonly targetUrl: string;
    };
  },
): SeededTask {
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
  return seedAttempt(
    stateDirectory,
    task,
    { ending: (attempt) => ({ delivered: attempt }), presentedRevision: 1 },
    (insert, id, attempt) => {
      insert(
        `INSERT INTO task_delivery_evidence (task_id, id, attempt_id, summary, captured_at, changes, checks)
         VALUES (?6, ?1, ?1, ?2, ?3, ?4, ?5)`,
        attempt,
        task.summary,
        Date.now(),
        JSON.stringify(changes),
        JSON.stringify(checks),
        id,
      );
      insert(
        `INSERT INTO task_delivery_revisions (task_id, number, attempt_id, review, presented_at)
         VALUES (?, 1, ?, '"open"', ?)`,
        id,
        attempt,
        Date.now(),
      );
      if (task.preview)
        insert(
          "INSERT INTO task_delivery_previews (attempt_id, preview) VALUES (?, ?)",
          attempt,
          JSON.stringify(task.preview),
        );
    },
  );
}

/** Writes a Local Task whose agent gave up, which asks the owner how to go on. */
export function seedFailedTask(
  stateDirectory: string,
  task: SeededWork & { readonly said: string },
): SeededTask {
  return seedAttempt(
    stateDirectory,
    task,
    { ending: () => ({ gave_up: { summary: task.said } }), failureQuestion: "open" },
    () => undefined,
  );
}

/** Writes a Local Task that nobody works on: its agent gave up, and that was dealt with. */
export function seedIdleTask(stateDirectory: string, task: SeededWork): SeededTask {
  return seedAttempt(
    stateDirectory,
    task,
    { ending: () => ({ gave_up: { summary: "" } }) },
    () => undefined,
  );
}

/** Writes a Local Task whose agent still works. */
export function seedRunningTask(stateDirectory: string, task: SeededWork): SeededTask {
  return seedAttempt(stateDirectory, task, {}, () => undefined);
}
