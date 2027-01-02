import type { HasDefault, IsPrimaryKey, NotNull } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Int, Table, Text } from "./schema-types.ts";
import { workspaces } from "./schema.ts";

// Opaque reference to the Accounts-owned connection. Each Workspace selects its own app.
export const workspaceLarkApps: Table<
  "workspace_lark_apps",
  {
    workspaceId: IsPrimaryKey<NotNull<Text<"workspace_id">>>;
    connectionId: NotNull<Text<"connection_id">>;
    enabledAt: Int<"enabled_at">;
    removeAt: Int<"remove_at">;
    autoJoin: HasDefault<NotNull<Int<"auto_join">>>;
  }
> = sqliteTable("workspace_lark_apps", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  enabledAt: integer("enabled_at"),
  removeAt: integer("remove_at"),
  autoJoin: integer("auto_join").notNull().default(0),
  connectionId: text("connection_id").notNull().unique(),
});

// A claim survives even hard deletion. A former address can never point at another Workspace.
export const workspaceAddresses: Table<
  "workspace_addresses",
  {
    address: IsPrimaryKey<NotNull<Text<"address">>>;
    workspaceId: NotNull<Text<"workspace_id">>;
  }
> = sqliteTable(
  "workspace_addresses",
  {
    address: text("address").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
  },
  (table) => [index("workspace_addresses_workspace_idx").on(table.workspaceId)],
);
