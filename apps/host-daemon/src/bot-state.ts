import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { openSqliteReader } from "@sigo/sqlite-store";

/** Authoritative Bot runtime store (Bots, Skills, Connectors, Model access, Routines) inside the Host daemon state directory. */
export function botsSqlitePath(stateDirectory: string): string {
  return join(stateDirectory, "bots.sqlite");
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

/**
 * Whether persisted Bot state has work that must run without waiting for a request (ADR-0049 decision 8): a Bot that is
 * not paused (it may hold runs to supervise, brain wakes, or quota resumes) or an enabled Routine (scheduler, webhooks).
 * A cheap read-only query; it never runs migrations or brings up the Pi engine, Skills sync, or CLI agent detection.
 * An unreadable store answers `true` so the eager build surfaces the failure as before.
 */
export function botRuntimeNeededAtBoot(stateDirectory: string): boolean {
  const path = botsSqlitePath(stateDirectory);
  if (!existsSync(path)) return false;
  let db: DatabaseSync;
  try {
    db = openSqliteReader(path);
  } catch {
    return true;
  }
  try {
    const activeBot =
      hasTable(db, "bot_bots") &&
      db.prepare("SELECT 1 FROM bot_bots WHERE status <> 'paused' LIMIT 1").get() !== undefined;
    if (activeBot) return true;
    return (
      hasTable(db, "routine_routines") &&
      db.prepare("SELECT 1 FROM routine_routines WHERE enabled = 1 LIMIT 1").get() !== undefined
    );
  } catch {
    return true;
  } finally {
    db.close();
  }
}
