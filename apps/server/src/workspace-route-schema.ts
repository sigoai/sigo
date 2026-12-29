import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workspaceRoutes = sqliteTable("workspace_routes", {
  workspaceId: text("workspace_id").primaryKey(),
  bindingId: text("binding_id").notNull().unique(),
  recoveryGeneration: integer("recovery_generation").notNull(),
  phase: text("phase", { enum: ["open", "freezing", "frozen", "smoke"] }).notNull(),
  operationId: text("operation_id"),
});
