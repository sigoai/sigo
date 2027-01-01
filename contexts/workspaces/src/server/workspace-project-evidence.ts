import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  addEvidenceInputSchema,
  evidenceIdentitySchema,
  PROJECT_EVIDENCE_COLLECTION,
  projectEvidenceSchema,
  type ProjectEvidence,
} from "../project-evidence-contract.ts";
import { hasActiveOutcome } from "./workspace-project-outcomes.ts";
import { readActiveProject, writeProjectEvent } from "./workspace-project-rows.ts";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "./workspace-store-kernel.ts";

const storedEvidence = z.object({ value: z.string() });

function readEvidence(raw: unknown): ProjectEvidence {
  return projectEvidenceSchema.parse(JSON.parse(storedEvidence.parse(raw).value));
}

export function readProjectEvidence(tx: SqliteExecutor): ProjectEvidence[] {
  return tx.all("SELECT value FROM project_evidence ORDER BY created_at, id").map(readEvidence);
}

export function changeEvidence(
  ctx: WorkspaceMutationContext,
  raw: unknown,
  adding: boolean,
): { evidence: ProjectEvidence } {
  const input = adding
    ? addEvidenceInputSchema.safeParse(raw)
    : evidenceIdentitySchema.safeParse(raw);
  if (!input.success) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Choose a Document, an HTTP link or a check with a result.",
    );
  }
  const { id, projectId, outcomeId } = input.data;
  if (!readActiveProject(ctx.tx, projectId) || !hasActiveOutcome(ctx.tx, projectId, outcomeId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active outcome in this Project.");
  }
  const existing = ctx.tx.get("SELECT value FROM project_evidence WHERE id = ?", id);
  let evidence: ProjectEvidence;
  if (adding) {
    const payload = addEvidenceInputSchema.parse(input.data);
    if (existing) throw new WorkspaceStoreError("CONFLICT", "That evidence already exists.");
    if (
      payload.kind === "document" &&
      !ctx.tx.get("SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL", payload.documentId)
    ) {
      throw new WorkspaceStoreError("NOT_FOUND", "Choose an active Document in this Workspace.");
    }
    evidence = { ...payload, createdBy: ctx.actorAccountId, createdAt: ctx.now };
    ctx.tx.run(
      "INSERT INTO project_evidence (id, outcome_id, created_at, value) VALUES (?, ?, ?, ?)",
      id,
      outcomeId,
      ctx.now,
      JSON.stringify(evidence),
    );
  } else {
    if (!existing) throw new WorkspaceStoreError("NOT_FOUND", "Choose evidence on this outcome.");
    evidence = readEvidence(existing);
    if (evidence.projectId !== projectId || evidence.outcomeId !== outcomeId) {
      throw new WorkspaceStoreError("NOT_FOUND", "Choose evidence on this outcome.");
    }
    ctx.tx.run("DELETE FROM project_evidence WHERE id = ?", id);
  }
  ctx.emitChange({
    collection: PROJECT_EVIDENCE_COLLECTION,
    entityId: id,
    op: adding ? "upsert" : "delete",
    payload: adding ? evidence : null,
  });
  writeProjectEvent(ctx, {
    projectId,
    kind: adding ? "evidence_added" : "evidence_removed",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: adding ? null : JSON.stringify(evidence),
    toValue: adding ? JSON.stringify(evidence) : null,
  });
  return { evidence };
}
