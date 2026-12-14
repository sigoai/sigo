import type { SqliteStore } from "@sigo/sqlite-store";

import { createRunMethods, type RunMethods } from "./bot-task-store-runs.ts";
import { createTaskMethods, type TaskMethods } from "./bot-task-store-tasks.ts";

export {
  parsePersistedAutonomyLevel,
  parsePersistedGuardrails,
  type BotRunRow,
  type CreateTaskStoreInput,
  type InsertDelegatedAnswerInput,
  type InsertRunStoreInput,
} from "./bot-task-store-rows.ts";

/** Authoritative SQLite repository for `bot_tasks`, `bot_runs`, and `bot_delegated_answers`. */
export interface BotTaskStore extends TaskMethods, RunMethods {}

export function createBotTaskStore(sqlite: SqliteStore, environmentId: string): BotTaskStore {
  const runs = createRunMethods(sqlite);
  const tasks = createTaskMethods(sqlite, environmentId, (botId, executor) =>
    runs.syncBotTaskCounts(botId, executor),
  );
  return { ...tasks, ...runs };
}
