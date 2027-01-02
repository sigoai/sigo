import type { SqliteExecutor } from "@sigo/sqlite-store";

import { allocateManualOrderKeys, generateManualOrderKey } from "../contract/sort-key.ts";
import {
  PROJECT_OUTCOMES_COLLECTION,
  addOutcomeInputSchema,
  moveOutcomeInputSchema,
  outcomeInterval,
  type OutcomePosition,
  updateOutcomeInputSchema,
  outcomeIdentitySchema,
  projectOutcomeSchema,
  type ProjectOutcome,
} from "../project-outcome-contract.ts";
import { readActiveProject, writeProjectEvent } from "./workspace-project-rows.ts";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "./workspace-store-kernel.ts";

const columns = `id, project_id AS projectId, sentence, note, order_key AS orderKey,
  met_by AS metBy, met_at AS metAt, deleted_at AS deletedAt`;

export function hasActiveOutcome(
  tx: SqliteExecutor,
  projectId: string | null,
  id: string,
): boolean {
  return projectId !== null && readActiveOutcome(tx, projectId, id) !== null;
}

export function readActiveOutcome(
  tx: SqliteExecutor,
  projectId: string,
  id: string,
): ProjectOutcome | null {
  const row = tx.get(
    `SELECT ${columns} FROM project_outcomes WHERE project_id = ? AND id = ? AND deleted_at IS NULL`,
    projectId,
    id,
  );
  return row ? projectOutcomeSchema.parse(row) : null;
}

export function readProjectOutcomes(tx: SqliteExecutor): ProjectOutcome[] {
  return tx
    .all(`SELECT ${columns} FROM project_outcomes ORDER BY project_id, order_key`)
    .map((row) => projectOutcomeSchema.parse(row));
}

function insertKey(ctx: WorkspaceMutationContext, position: OutcomePosition, current?: string) {
  const { projectId, id } = position;
  const siblings = ctx.tx
    .all(
      `SELECT ${columns} FROM project_outcomes WHERE project_id = ? AND deleted_at IS NULL AND id <> ? ORDER BY order_key`,
      projectId,
      id,
    )
    .map((row) => projectOutcomeSchema.parse(row));
  const interval = outcomeInterval(siblings, position);
  if (!interval) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "The outcome order changed. Refresh and choose its position again.",
    );
  }
  const { index, low, high } = interval;
  const from = current ? siblings.filter((row) => row.orderKey < current).length + 1 : 0;
  const to = index + 1;
  if (current && (!low || low < current) && (!high || current < high))
    return { orderKey: current, from, to };
  const key = generateManualOrderKey(low, high);
  if (key.length <= 64) return { orderKey: key, from, to };

  // Leave the requested slot open and publish only the siblings whose keys changed.
  const keys = allocateManualOrderKeys(siblings.length + 1);
  for (const [offset, sibling] of siblings.entries()) {
    const orderKey = keys[offset < index ? offset : offset + 1]!;
    if (sibling.orderKey === orderKey) continue;
    ctx.tx.run("UPDATE project_outcomes SET order_key = ? WHERE id = ?", orderKey, sibling.id);
    emitOutcome(ctx, { ...sibling, orderKey });
  }
  return { orderKey: keys[index]!, from, to };
}

export function addOutcome(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { outcome: ProjectOutcome } {
  const input = addOutcomeInputSchema.safeParse(raw);
  if (!input.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Enter an outcome sentence.");
  const { projectId, id, sentence } = input.data;
  if (!readActiveProject(ctx.tx, projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active Project.");
  }
  if (ctx.tx.get("SELECT 1 FROM project_outcomes WHERE id = ?", id)) {
    throw new WorkspaceStoreError("CONFLICT", "That outcome already exists.");
  }
  const { orderKey } = insertKey(ctx, input.data);
  const outcome = {
    projectId,
    id,
    sentence,
    note: null,
    orderKey,
    metAt: null,
    metBy: null,
    deletedAt: null,
  };
  ctx.tx.run(
    "INSERT INTO project_outcomes (id, project_id, sentence, order_key) VALUES (?, ?, ?, ?)",
    id,
    projectId,
    sentence,
    orderKey,
  );
  return publish(ctx, "outcome_added", null, outcome);
}

type OutcomeChange =
  | "outcome_deleted"
  | "outcome_moved"
  | "outcome_met"
  | "outcome_reopened"
  | "outcome_updated";

export function changeOutcome(
  ctx: WorkspaceMutationContext,
  raw: unknown,
  kind: OutcomeChange,
): { outcome: ProjectOutcome } {
  const schema =
    kind === "outcome_updated"
      ? updateOutcomeInputSchema
      : kind === "outcome_moved"
        ? moveOutcomeInputSchema
        : outcomeIdentitySchema;
  const input = schema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Choose an outcome.");
  const { id, projectId } = input.data;
  const previous = readActiveOutcome(ctx.tx, projectId, id);
  if (!previous || !readActiveProject(ctx.tx, projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active outcome in this Project.");
  }
  if (kind === "outcome_updated") {
    const patch = updateOutcomeInputSchema.parse(input.data);
    const sentence = patch.sentence ?? previous.sentence;
    const note = patch.note === undefined ? previous.note : patch.note;
    if (sentence === previous.sentence && note === previous.note) return { outcome: previous };
    const outcome = { ...previous, sentence, note };
    ctx.tx.run(
      "UPDATE project_outcomes SET sentence = ?, note = ? WHERE id = ?",
      sentence,
      note ?? null,
      id,
    );
    return publish(ctx, kind, previous, outcome);
  }
  if (kind === "outcome_moved") {
    const { orderKey, from, to } = insertKey(ctx, input.data, previous.orderKey);
    if (orderKey === previous.orderKey) return { outcome: previous };
    ctx.tx.run("UPDATE project_outcomes SET order_key = ? WHERE id = ?", orderKey, id);
    return publish(ctx, kind, previous, { ...previous, orderKey }, { kind: "move", from, to });
  }
  if (kind === "outcome_deleted") {
    ctx.tx.run("UPDATE project_outcomes SET deleted_at = ? WHERE id = ?", ctx.now, id);
    ctx.clearOutcomeReferences(id);
    return publish(ctx, kind, previous, { ...previous, deletedAt: ctx.now });
  }
  const met = kind === "outcome_met";
  if (met === (previous.metAt !== null)) return { outcome: previous };
  const outcome = {
    ...previous,
    metAt: met ? ctx.now : null,
    metBy: met ? ctx.actorAccountId : null,
  };
  ctx.tx.run(
    "UPDATE project_outcomes SET met_at = ?, met_by = ? WHERE id = ?",
    outcome.metAt,
    outcome.metBy,
    id,
  );
  return publish(ctx, kind, previous, outcome);
}

function publish(
  ctx: WorkspaceMutationContext,
  kind: "outcome_added" | OutcomeChange,
  previous: ProjectOutcome | null,
  outcome: ProjectOutcome,
  details?: { kind: "move"; from: number; to: number },
) {
  emitOutcome(ctx, outcome);
  writeProjectEvent(ctx, {
    projectId: outcome.projectId,
    kind,
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    ...(details && { details }),
    fromValue: previous && JSON.stringify(previous),
    toValue: JSON.stringify(outcome),
  });
  return { outcome };
}

function emitOutcome(ctx: WorkspaceMutationContext, outcome: ProjectOutcome) {
  ctx.emitChange({
    collection: PROJECT_OUTCOMES_COLLECTION,
    entityId: outcome.id,
    op: "upsert",
    payload: outcome,
  });
}
