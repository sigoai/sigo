import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const explainerReports = sqliteTable(
  "explainer_reports",
  {
    id: text().primaryKey(),
    ownerId: text("owner_id").notNull(),
    explainerId: text("explainer_id").notNull(),
    slug: text().notNull(),
    version: integer().notNull(),
    reason: text().notNull(),
    details: text().notNull(),
    createdAt: integer("created_at").notNull(),
    intakeCompletedAt: integer("intake_completed_at"),
    operatorId: text("operator_id"),
    decision: text(),
    decidedAt: integer("decided_at"),
    completedAt: integer("completed_at"),
    retryAfter: integer("retry_after").notNull().default(0),
  },
  (table) => [
    index("explainer_reports_queue_idx").on(table.completedAt, table.createdAt),
    index("explainer_reports_retry_idx").on(
      table.completedAt,
      table.decision,
      table.retryAfter,
      table.createdAt,
    ),
  ],
);

export const explainerReportLimits = sqliteTable(
  "explainer_report_limits",
  {
    source: text().primaryKey(),
    expiresAt: integer("expires_at").notNull(),
    count: integer().notNull(),
  },
  (table) => [index("explainer_report_limits_expiry_idx").on(table.expiresAt)],
);
