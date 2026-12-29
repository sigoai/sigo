import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workspaceRoutes = sqliteTable("workspace_routes", {
  workspaceId: text("workspace_id").primaryKey(),
  bindingId: text("binding_id").notNull().unique(),
  recoveryGeneration: integer("recovery_generation").notNull(),
  phase: text("phase", { enum: ["open", "freezing", "frozen", "smoke"] }).notNull(),
  operationId: text("operation_id"),
});

export const workspaceRecoveryNotices = sqliteTable(
  "workspace_recovery_notices",
  {
    workspaceId: text("workspace_id").notNull(),
    operationId: text("operation_id").notNull(),
    recoveryGeneration: integer("recovery_generation").notNull(),
    pointAt: integer("point_at").notNull(),
    frozenAt: integer("frozen_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.recoveryGeneration] })],
);
