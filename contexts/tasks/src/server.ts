import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceContentModule } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  TASKS_COLLECTION,
  createTaskInputSchema,
  deleteTaskInputSchema,
  formatTaskIdentifier,
  type TaskRow,
} from "./contract.ts";

// Minimal tracer-bullet Task content module for `WorkspaceStore` (SIGO-649).
// SIGO-652 expands this module with default statuses, properties, events, and 30-day restore/purge.

const TASK_NUMBER_COUNTER = "task_number";

export const TASKS_DO_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "tasks",
  prefix: "task_",
  migrations: [
    {
      version: 1,
      name: "create_task_items",
      sql: `
        CREATE TABLE task_items (
          id TEXT PRIMARY KEY,
          number INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          deleted_at INTEGER
        );

        CREATE INDEX task_items_deleted_number_idx ON task_items (deleted_at, number);
      `,
    },
  ],
};

const storedTaskRowSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  created_by: z.string(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  deleted_at: z.number().int().nullable(),
});

function toTaskRow(raw: Record<string, unknown>, workspaceKey: string): TaskRow {
  const row = storedTaskRowSchema.parse(raw);
  return {
    id: row.id,
    number: row.number,
    identifier: formatTaskIdentifier(workspaceKey, row.number),
    title: row.title,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

/** Registers the tracer-bullet Tasks content module with `WorkspaceStoreKernel`. */
export function createTasksWorkspaceModule(): WorkspaceContentModule {
  return {
    name: "tasks",
    migrations: TASKS_DO_MIGRATIONS,
    mutations: {
      [CREATE_TASK_MUTATION]: (ctx, rawPayload) => {
        const parsed = createTaskInputSchema.safeParse(rawPayload);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid create task input.");
        }
        const { id, title } = parsed.data;
        const existing = ctx.tx.get("SELECT id FROM task_items WHERE id = ?", id);
        if (existing) {
          throw new WorkspaceStoreError("CONFLICT", "Task id already exists.");
        }
        const number = ctx.nextCounter(TASK_NUMBER_COUNTER);
        ctx.tx.run(
          `INSERT INTO task_items (id, number, title, created_by, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          id,
          number,
          title,
          ctx.actorAccountId,
          ctx.now,
          ctx.now,
        );
        const task: TaskRow = {
          id,
          number,
          identifier: formatTaskIdentifier(ctx.workspaceKey, number),
          title,
          createdBy: ctx.actorAccountId,
          createdAt: ctx.now,
          updatedAt: ctx.now,
          deletedAt: null,
        };
        ctx.emitChange({
          collection: TASKS_COLLECTION,
          op: "upsert",
          entityId: id,
          payload: task,
        });
        return { task };
      },
      [DELETE_TASK_MUTATION]: (ctx, rawPayload) => {
        const parsed = deleteTaskInputSchema.safeParse(rawPayload);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid delete task input.");
        }
        const { id } = parsed.data;
        const existing = ctx.tx.get("SELECT id, deleted_at FROM task_items WHERE id = ?", id);
        if (!existing || existing["deleted_at"] !== null) {
          throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
        }
        ctx.tx.run(
          "UPDATE task_items SET deleted_at = ?, updated_at = ? WHERE id = ?",
          ctx.now,
          ctx.now,
          id,
        );
        ctx.emitChange({
          collection: TASKS_COLLECTION,
          op: "delete",
          entityId: id,
          payload: null,
        });
        ctx.emitLifecycleEvent({
          kind: "entity_deleted",
          workspaceId: ctx.workspaceId,
          entityType: "task",
          entityId: id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        return { deleted: true };
      },
    },
    readSnapshot: (tx, workspaceKey) => {
      const rows = tx.all(
        `SELECT id, number, title, created_by, created_at, updated_at, deleted_at
         FROM task_items
         WHERE deleted_at IS NULL
         ORDER BY number ASC`,
      );
      return [
        {
          collection: TASKS_COLLECTION,
          items: rows.map((row) => toTaskRow(row, workspaceKey)),
        },
      ];
    },
  };
}
