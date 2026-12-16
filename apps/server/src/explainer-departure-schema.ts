import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workspaceExplainerDepartures = sqliteTable(
  "workspace_explainer_departures",
  {
    generation: integer("generation").primaryKey({ autoIncrement: true }),
    workspaceId: text("workspace_id").notNull(),
    accountId: text("account_id").notNull(),
    authorName: text("author_name"),
    dueAt: integer("due_at"),
  },
  (table) => [
    index("workspace_explainer_departures_subject_idx").on(
      table.workspaceId,
      table.accountId,
      table.generation,
    ),
    index("workspace_explainer_departures_due_idx").on(table.dueAt),
  ],
);
