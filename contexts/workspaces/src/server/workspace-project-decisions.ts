import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  PROJECT_DECISIONS_COLLECTION,
  decisionInputSchema,
  decisionIdentitySchema,
  projectDecisionSchema,
  type ProjectDecision,
} from "../project-decision-contract.ts";
import { readActiveProject, writeProjectEvent } from "./workspace-project-rows.ts";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "./workspace-store-kernel.ts";

const columns = `id, project_id AS projectId, text, author_account_id AS authorAccountId,
  created_at AS createdAt, taken_back_at AS takenBackAt`;

export function readProjectDecisions(tx: SqliteExecutor): ProjectDecision[] {
  return tx
    .all(`SELECT ${columns} FROM project_decisions ORDER BY project_id, created_at DESC, id DESC`)
    .map((row) => projectDecisionSchema.parse(row));
}

export function addDecision(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { decision: ProjectDecision } {
  const input = decisionInputSchema.safeParse(raw);
  if (!input.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Enter a decision of up to 300 characters.");
  const { projectId, id, text } = input.data;
  if (!readActiveProject(ctx.tx, projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active Project.");
  }
  if (ctx.tx.get("SELECT 1 FROM project_decisions WHERE id = ?", id)) {
    throw new WorkspaceStoreError("CONFLICT", "That decision already exists.");
  }
  const decision = {
    projectId,
    id,
    text,
    authorAccountId: ctx.actorAccountId,
    createdAt: ctx.now,
    takenBackAt: null,
  };
  ctx.tx.run(
    "INSERT INTO project_decisions (id, project_id, text, author_account_id, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    projectId,
    text,
    ctx.actorAccountId,
    ctx.now,
  );
  return publish(ctx, "decision_added", null, decision);
}

type DecisionChange = "decision_updated" | "decision_taken_back" | "decision_restored";

export function changeDecision(
  ctx: WorkspaceMutationContext,
  raw: unknown,
  kind: DecisionChange,
): { decision: ProjectDecision } {
  const input =
    kind === "decision_updated"
      ? decisionInputSchema.safeParse(raw)
      : decisionIdentitySchema.safeParse(raw);
  if (!input.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Check the decision and try again.");
  const { projectId, id } = input.data;
  const project = readActiveProject(ctx.tx, projectId);
  const row = ctx.tx.get(
    `SELECT ${columns} FROM project_decisions WHERE project_id = ? AND id = ?`,
    projectId,
    id,
  );
  if (!project || !row)
    throw new WorkspaceStoreError("NOT_FOUND", "Choose a decision in this Project.");
  const previous = projectDecisionSchema.parse(row);
  if (
    ctx.actorAccountId !== previous.authorAccountId &&
    ctx.actorAccountId !== project.leadAccountId
  ) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Ask the author or Project lead to change this decision.",
    );
  }
  if (kind === "decision_updated" && previous.takenBackAt !== null) {
    throw new WorkspaceStoreError(
      "NOT_FOUND",
      "This decision was taken back. Choose another decision.",
    );
  }
  const text =
    "text" in input.data && typeof input.data.text === "string" ? input.data.text : previous.text;
  const takenBackAt = kind === "decision_taken_back" ? (previous.takenBackAt ?? ctx.now) : null;
  if (text === previous.text && takenBackAt === previous.takenBackAt) return { decision: previous };
  ctx.tx.run(
    "UPDATE project_decisions SET text = ?, taken_back_at = ? WHERE id = ?",
    text,
    takenBackAt,
    id,
  );
  return publish(ctx, kind, previous, { ...previous, text, takenBackAt });
}

function publish(
  ctx: WorkspaceMutationContext,
  kind: "decision_added" | DecisionChange,
  previous: ProjectDecision | null,
  decision: ProjectDecision,
) {
  ctx.emitChange({
    collection: PROJECT_DECISIONS_COLLECTION,
    entityId: decision.id,
    op: "upsert",
    payload: decision,
  });
  writeProjectEvent(ctx, {
    projectId: decision.projectId,
    kind,
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: previous && JSON.stringify(previous),
    toValue: JSON.stringify(decision),
  });
  return { decision };
}
