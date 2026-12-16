import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskLabelChanges, TaskLabelRow } from "../contract/task-labels.ts";
import { resolveTaskLabel } from "../domain/task-labels.ts";

const actorSchema: z.ZodObject<{
  actorId: z.ZodString;
  actorName: z.ZodNullable<z.ZodString>;
}> = z.object({ actorId: z.string(), actorName: z.string().nullable() });
const versionSchema = actorSchema.extend({ version: z.number().int() });
const scopeSchema: z.ZodType<{
  id: string;
  before: string[];
  after: string[];
  version: number;
  observedAt?: number | undefined;
  conflict?: Actor | undefined;
}> = z.object({
  id: z.string(),
  before: z.array(z.string()),
  after: z.array(z.string()),
  version: z.number().int(),
  observedAt: z.number().int().optional(),
  conflict: actorSchema.optional(),
});
const scopesSchema = z.array(scopeSchema);
const targetSchema = z.object({ taskId: z.string(), scopesJson: z.string() });
type Scope = z.infer<typeof scopeSchema>;
type Actor = z.infer<typeof actorSchema>;
type Version = z.infer<typeof versionSchema>;
type LabelMap = ReadonlyMap<string, TaskLabelRow>;

function scopeId(id: string, labels: LabelMap): string {
  return resolveTaskLabel(id, labels)?.id ?? id;
}

function scopeMembers(ids: readonly string[], id: string, labels: LabelMap): string[] {
  return ids.filter((raw) => scopeId(raw, labels) === id).sort();
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function readVersion(
  ctx: WorkspaceMutationContext,
  taskId: string,
  labelId: string,
  scope: "raw" | "canonical",
): Version | undefined {
  const row = ctx.tx.get(
    `SELECT version, actor_id AS actorId, actor_name AS actorName
       FROM task_label_assignment_writes WHERE task_id = ? AND label_id = ? AND scope = ?`,
    taskId,
    labelId,
    scope,
  );
  return row && versionSchema.parse(row);
}

function writeVersion(
  ctx: WorkspaceMutationContext,
  taskId: string,
  labelId: string,
  scope: "raw" | "canonical",
  version: number,
) {
  ctx.tx.run(
    `INSERT INTO task_label_assignment_writes (task_id, label_id, scope, version, actor_id, actor_name)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id, label_id, scope) DO UPDATE SET version = excluded.version,
       actor_id = excluded.actor_id, actor_name = excluded.actor_name`,
    taskId,
    labelId,
    scope,
    version,
    ctx.actorAccountId,
    ctx.actorName,
  );
}

function readOperation(ctx: WorkspaceMutationContext, operationId: string) {
  const row = ctx.tx.get(
    "SELECT undone FROM task_label_undo_operations WHERE actor_id = ? AND operation_id = ?",
    ctx.actorAccountId,
    operationId,
  );
  return row && z.object({ undone: z.number() }).parse(row);
}

function parseTarget(raw: unknown) {
  const row = targetSchema.parse(raw);
  return { taskId: row.taskId, scopes: scopesSchema.parse(JSON.parse(row.scopesJson)) };
}

function staleScope(
  ctx: WorkspaceMutationContext,
  taskId: string,
  scope: Scope,
  currentIds: readonly string[],
  labels: LabelMap,
): Actor | undefined {
  if (scope.conflict) return scope.conflict;
  const latest = readVersion(ctx, taskId, scope.id, "canonical");
  if (latest && latest.version !== scope.version) return latest;

  const references = new Set([scope.id, ...scope.before, ...scope.after]);
  for (const id of references) {
    const rawWrite = readVersion(ctx, taskId, id, "raw");
    if (rawWrite && rawWrite.version > (scope.observedAt ?? scope.version)) return rawWrite;
    if (resolveTaskLabel(id, labels)?.id !== scope.id) {
      const actorId = labels.get(id)?.updatedBy;
      return { actorId: actorId ?? "", actorName: null };
    }
  }
  if (!latest || !sameIds(scope.after, scopeMembers(currentIds, scope.id, labels))) {
    const addedAlias = scopeMembers(currentIds, scope.id, labels).find(
      (id) => !scope.after.includes(id),
    );
    return { actorId: (addedAlias && labels.get(addedAlias)?.updatedBy) || "", actorName: null };
  }
  return undefined;
}

/** Tombstones retain the writer of a removed assignment. Canonical scopes also guard alias edits. */
export function recordTaskLabelWrites(
  ctx: WorkspaceMutationContext,
  taskId: string,
  currentIds: readonly string[],
  nextIds: readonly string[],
  changes: TaskLabelChanges,
  labels: LabelMap,
  {
    operationId,
    guardLabelId,
  }: {
    readonly operationId?: string | undefined;
    readonly guardLabelId?: string | undefined;
  },
): void {
  const changedIds = [...changes.added, ...changes.removed];
  const scopes = new Set(changedIds.map((id) => scopeId(id, labels)));
  const version = ctx.nextCounter("task_label_assignment_version");
  if (operationId !== undefined) {
    let initializeGuard = false;
    const touched = new Map<string, Pick<Scope, "version" | "observedAt">>(
      [...scopes].map((id) => [id, { version }]),
    );
    if (guardLabelId !== undefined && !touched.has(guardLabelId)) {
      const existing = readVersion(ctx, taskId, guardLabelId, "canonical");
      touched.set(guardLabelId, { version: existing?.version ?? version, observedAt: version });
      initializeGuard = existing === undefined;
    }
    recordUndoTarget(ctx, operationId, taskId, currentIds, nextIds, labels, touched);
    if (guardLabelId !== undefined && initializeGuard) {
      writeVersion(ctx, taskId, guardLabelId, "canonical", version);
    }
  }
  for (const id of changedIds) writeVersion(ctx, taskId, id, "raw", version);
  for (const id of scopes) writeVersion(ctx, taskId, id, "canonical", version);
}

function recordUndoTarget(
  ctx: WorkspaceMutationContext,
  operationId: string,
  taskId: string,
  currentIds: readonly string[],
  nextIds: readonly string[],
  labels: LabelMap,
  touched: ReadonlyMap<string, Pick<Scope, "version" | "observedAt">>,
): void {
  if (readOperation(ctx, operationId)?.undone) {
    throw new WorkspaceStoreError("CONFLICT", "This label change has already been undone.");
  }
  ctx.tx.run(
    "INSERT OR IGNORE INTO task_label_undo_operations (actor_id, operation_id) VALUES (?, ?)",
    ctx.actorAccountId,
    operationId,
  );
  const existing = ctx.tx.get(
    `SELECT task_id AS taskId, scopes_json AS scopesJson FROM task_label_undo_targets
       WHERE actor_id = ? AND operation_id = ? AND task_id = ?`,
    ctx.actorAccountId,
    operationId,
    taskId,
  );
  const scopes = new Map(parseTargetScopes(existing).map((scope) => [scope.id, scope]));
  for (const [id, write] of touched) {
    const previous = scopes.get(id);
    const conflict = previous && staleScope(ctx, taskId, previous, currentIds, labels);
    scopes.set(id, {
      id,
      before: previous?.before ?? scopeMembers(currentIds, id, labels),
      after: scopeMembers(nextIds, id, labels),
      ...write,
      ...(conflict && { conflict }),
    });
  }
  ctx.tx.run(
    `INSERT INTO task_label_undo_targets (actor_id, operation_id, task_id, scopes_json) VALUES (?, ?, ?, ?)
     ON CONFLICT(actor_id, operation_id, task_id) DO UPDATE SET scopes_json = excluded.scopes_json`,
    ctx.actorAccountId,
    operationId,
    taskId,
    JSON.stringify([...scopes.values()]),
  );
}

function parseTargetScopes(raw: unknown): Scope[] {
  return raw === undefined ? [] : parseTarget(raw).scopes;
}

export function readTaskLabelUndoTargets(
  ctx: WorkspaceMutationContext,
  operationId: string,
): { taskId: string; scopes: Scope[] }[] {
  const operation = readOperation(ctx, operationId);
  if (!operation || operation.undone) {
    throw new WorkspaceStoreError("CONFLICT", "This label change is no longer available to undo.");
  }
  return ctx.tx
    .all(
      `SELECT task_id AS taskId, scopes_json AS scopesJson FROM task_label_undo_targets
       WHERE actor_id = ? AND operation_id = ? ORDER BY task_id`,
      ctx.actorAccountId,
      operationId,
    )
    .map(parseTarget);
}

export function planTaskLabelUndo(
  ctx: WorkspaceMutationContext,
  task: { id: string; identifier: string | null; title: string; labelIds: readonly string[] },
  scopes: readonly Scope[],
  labels: LabelMap,
): string[] {
  const next = new Set(task.labelIds);
  for (const scope of scopes) {
    const conflict = staleScope(ctx, task.id, scope, task.labelIds, labels);
    if (conflict) {
      const name = ctx.getMember(conflict.actorId)?.name ?? conflict.actorName ?? "Someone";
      throw new WorkspaceStoreError(
        "CONFLICT",
        `${name} changed labels on ${task.identifier ?? task.title} after you did. Nothing was changed.`,
      );
    }
    for (const id of scope.after) next.delete(id);
    for (const id of scope.before) next.add(id);
  }
  return [...next].sort();
}

export function completeTaskLabelUndo(ctx: WorkspaceMutationContext, operationId: string): void {
  ctx.tx.run(
    "UPDATE task_label_undo_operations SET undone = 1 WHERE actor_id = ? AND operation_id = ?",
    ctx.actorAccountId,
    operationId,
  );
}

export function invalidateTaskLabelWrites(ctx: WorkspaceMutationContext, taskId: string): void {
  ctx.tx.run("DELETE FROM task_label_assignment_writes WHERE task_id = ?", taskId);
}
