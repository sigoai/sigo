import type { IsPrimaryKey, NotNull } from "drizzle-orm";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

import { workspaces, type Table, type Text } from "./schema.ts";

// Opaque reference to the Accounts-owned connection. Each Workspace selects its own app.
export const workspaceLarkApps: Table<
  "workspace_lark_apps",
  {
    workspaceId: IsPrimaryKey<NotNull<Text<"workspace_id">>>;
    connectionId: NotNull<Text<"connection_id">>;
  }
> = sqliteTable("workspace_lark_apps", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  connectionId: text("connection_id").notNull().unique(),
});
