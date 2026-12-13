import { BOT_MIGRATIONS } from "@sigo/bots/server";
import { CONNECTOR_MIGRATIONS } from "@sigo/connectors/server";
import { MODEL_ACCESS_MIGRATIONS } from "@sigo/model-access/server";
import { ROUTINE_MIGRATIONS } from "@sigo/routines/server";
import { SKILL_MIGRATIONS } from "@sigo/skills/server";
import {
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";

export const BOT_RUNTIME_MIGRATIONS: readonly NamespaceMigrationSet[] = [
  BOT_MIGRATIONS,
  SKILL_MIGRATIONS,
  CONNECTOR_MIGRATIONS,
  MODEL_ACCESS_MIGRATIONS,
  ROUTINE_MIGRATIONS,
];

/** Storage fingerprint over the Bot runtime namespace migrations for startup health checks. */
export function checkBotRuntimeStorage(open: typeof openNodeSqliteStore): string {
  const store = open(":memory:");
  try {
    runNamespaceMigrations(store, BOT_RUNTIME_MIGRATIONS);
    return JSON.stringify(BOT_RUNTIME_MIGRATIONS);
  } finally {
    store.close();
  }
}
