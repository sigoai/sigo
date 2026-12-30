import { sql, type IsPrimaryKey, type NotNull } from "drizzle-orm";
import { check, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import type { Int, Text, Table } from "./schema-types.ts";

// Permanent decisions have no foreign key to disposable Workspace rows. Never import them
// from a Workspace recovery point or remove them when cleaning up delivery records.
export const workspacePurges: Table<
  "workspace_purges",
  {
    workspaceId: IsPrimaryKey<NotNull<Text<"workspace_id">>>;
    version: NotNull<Int<"version">>;
    rosterVersion: NotNull<Int<"roster_version">>;
    deletedAt: Int<"deleted_at">;
    decidedAt: NotNull<Int<"decided_at">>;
    reason: NotNull<Text<"reason">>;
  }
> = sqliteTable(
  "workspace_purges",
  {
    workspaceId: text("workspace_id").primaryKey(),
    version: integer("version").notNull(),
    rosterVersion: integer("roster_version").notNull(),
    deletedAt: integer("deleted_at"),
    decidedAt: integer("decided_at").notNull(),
    reason: text("reason").notNull(),
  },
  (table) => [check("workspace_purges_reason", sql`${table.reason} in ('expiry', 'account')`)],
);

// One entry per decision or Account departure, retained through grant and store acknowledgement.
export const workspaceCleanupDeliveries: Table<
  "workspace_cleanup_deliveries",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    workspaceId: NotNull<Text<"workspace_id">>;
    token: Text<"token">;
    intent: Text<"intent">;
  }
> = sqliteTable(
  "workspace_cleanup_deliveries",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    token: text("token"),
    intent: text("intent"),
  },
  (table) => [
    uniqueIndex("workspace_cleanup_pending_idx")
      .on(table.workspaceId)
      .where(sql`${table.intent} IS NOT NULL`),
  ],
);
