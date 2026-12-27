import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_VIEWS_COLLECTION,
  TASK_VIEW_LIMIT,
  TASK_VIEW_RESTORE_WINDOW_DAYS,
  createTaskViewInputSchema,
  taskViewIdInputSchema,
  taskViewRowSchema,
  updateTaskViewInputSchema,
  type TaskViewRow,
  type TaskViewVisibility,
} from "../contract/task-views.ts";

// Task views in `WorkspaceStore`. A private View is written to the change log for its creator only,
// so no other member's device ever receives it (ADR-0111).

const RESTORE_WINDOW_MS = TASK_VIEW_RESTORE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

const COLUMNS =
  "id, name, visibility, definition, sort_key, created_by, updated_by, created_at, updated_at, deleted_at";

const storedViewSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    visibility: z.string(),
    definition: z.string(),
    sort_key: z.string(),
    created_by: z.string(),
    updated_by: z.string(),
    created_at: z.number(),
    updated_at: z.number(),
    deleted_at: z.number().nullable(),
  })
  .transform((row) => ({
    deleted: row.deleted_at !== null,
    view: taskViewRowSchema.parse({
      id: row.id,
      name: row.name,
      visibility: row.visibility,
      definition: JSON.parse(row.definition) as unknown,
      sortKey: row.sort_key,
      createdBy: row.created_by,
      updatedBy: row.updated_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }),
  }));

/** Views `accountId` may see: every shared one and their own private ones. */
export function readTaskViews(tx: SqliteExecutor, accountId: string): TaskViewRow[] {
  return tx
    .all(
      `SELECT ${COLUMNS} FROM task_views
       WHERE deleted_at IS NULL AND (visibility = 'workspace' OR created_by = ?)
       ORDER BY sort_key, id`,
      accountId,
    )
    .map((raw) => storedViewSchema.parse(raw).view);
}

export function handleCreateTaskView(ctx: WorkspaceMutationContext, raw: unknown): null {
  const input = parse(createTaskViewInputSchema, raw);
  if (ctx.tx.get("SELECT 1 FROM task_views WHERE id = ?", input.id)) {
    throw new WorkspaceStoreError("CONFLICT", "View ID already exists.");
  }
  requireRoom(ctx, input.visibility);
  writeView(ctx, {
    ...input,
    createdBy: ctx.actorAccountId,
    updatedBy: ctx.actorAccountId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  return null;
}

export function handleUpdateTaskView(ctx: WorkspaceMutationContext, raw: unknown): null {
  const input = parse(updateTaskViewInputSchema, raw);
  const view = requireView(ctx, input.id, false);
  const nextVisibility = input.visibility ?? view.visibility;
  if (nextVisibility !== view.visibility) {
    if (view.createdBy !== ctx.actorAccountId) {
      throw new WorkspaceStoreError("FORBIDDEN", "Only its creator can make this View private.");
    }
    requireRoom(ctx, nextVisibility);
  }
  writeView(ctx, {
    ...view,
    name: input.name ?? view.name,
    visibility: nextVisibility,
    definition: input.definition ?? view.definition,
    sortKey: input.sortKey ?? view.sortKey,
    updatedBy: ctx.actorAccountId,
    updatedAt: ctx.now,
  });
  return null;
}

export function handleDeleteTaskView(ctx: WorkspaceMutationContext, raw: unknown): null {
  const view = requireView(ctx, parse(taskViewIdInputSchema, raw).id, false);
  ctx.tx.run("DELETE FROM task_views WHERE deleted_at <= ?", ctx.now - RESTORE_WINDOW_MS);
  ctx.tx.run("UPDATE task_views SET deleted_at = ? WHERE id = ?", ctx.now, view.id);
  ctx.emitChange({
    collection: TASK_VIEWS_COLLECTION,
    op: "delete",
    entityId: view.id,
    payload: null,
    ...audience(view),
  });
  return null;
}

export function handleRestoreTaskView(ctx: WorkspaceMutationContext, raw: unknown): null {
  const view = requireView(ctx, parse(taskViewIdInputSchema, raw).id, true);
  requireRoom(ctx, view.visibility);
  writeView(ctx, view);
  return null;
}

/** A person's private Views leave with them; what they shared stays with the Workspace. */
export function deletePrivateTaskViews(ctx: WorkspaceSystemTxContext, accountId: string): void {
  ctx.tx.run("DELETE FROM task_views WHERE visibility = 'private' AND created_by = ?", accountId);
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid View change.");
  return parsed.data;
}

function requireView(ctx: WorkspaceMutationContext, id: string, deleted: boolean): TaskViewRow {
  const raw = ctx.tx.get(`SELECT ${COLUMNS} FROM task_views WHERE id = ?`, id);
  const stored = raw === undefined ? undefined : storedViewSchema.parse(raw);
  // Another member's private View answers as a missing one, so its id says nothing about it.
  if (
    !stored ||
    stored.deleted !== deleted ||
    (stored.view.visibility === "private" && stored.view.createdBy !== ctx.actorAccountId)
  ) {
    throw new WorkspaceStoreError("NOT_FOUND", "This View no longer exists.");
  }
  return stored.view;
}

function requireRoom(ctx: WorkspaceMutationContext, visibility: TaskViewVisibility): void {
  const count = readTaskViews(ctx.tx, ctx.actorAccountId).filter(
    (view) => view.visibility === visibility,
  ).length;
  if (count < TASK_VIEW_LIMIT) return;
  throw new WorkspaceStoreError(
    "INVALID_MUTATION",
    visibility === "workspace"
      ? `This Workspace has ${String(TASK_VIEW_LIMIT)} shared Views, the most it can have.`
      : `You have ${String(TASK_VIEW_LIMIT)} private Views here, the most you can have.`,
  );
}

function audience(view: TaskViewRow) {
  return view.visibility === "private" ? { audienceAccountId: view.createdBy } : {};
}

function writeView(ctx: WorkspaceMutationContext, view: TaskViewRow): void {
  ctx.tx.run(
    `INSERT INTO task_views (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, visibility = excluded.visibility,
       definition = excluded.definition, sort_key = excluded.sort_key,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at, deleted_at = NULL`,
    view.id,
    view.name,
    view.visibility,
    JSON.stringify(view.definition),
    view.sortKey,
    view.createdBy,
    view.updatedBy,
    view.createdAt,
    view.updatedAt,
  );
  ctx.emitChange({
    collection: TASK_VIEWS_COLLECTION,
    op: "upsert",
    entityId: view.id,
    payload: view,
    ...audience(view),
  });
}
