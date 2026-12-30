import type { IsPrimaryKey, NotNull } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { workspaces, type Table, type Text, type Int } from "./schema.ts";

// Opaque reference to the Accounts-owned connection. Each Workspace selects its own app.
export const workspaceLarkApps: Table<
  "workspace_lark_apps",
  {
    workspaceId: IsPrimaryKey<NotNull<Text<"workspace_id">>>;
    connectionId: NotNull<Text<"connection_id">>;
    enabledAt: Int<"enabled_at">;
  }
> = sqliteTable("workspace_lark_apps", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  enabledAt: integer("enabled_at"),
  connectionId: text("connection_id").notNull().unique(),
});
