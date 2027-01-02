import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  addEvidenceInputSchema,
  evidenceIdentitySchema,
  PROJECT_EVIDENCE_COLLECTION,
  projectEvidenceSchema,
  projectEvidenceEventSchema,
  type ProjectEvidence,
} from "../project-evidence-contract.ts";
import { readActiveOutcome } from "./workspace-project-outcomes.ts";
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
  const outcome = readActiveOutcome(ctx.tx, projectId, outcomeId);
  if (!readActiveProject(ctx.tx, projectId) || !outcome) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active outcome in this Project.");
  }
  const existing = ctx.tx.get("SELECT value FROM project_evidence WHERE id = ?", id);
  let evidence: ProjectEvidence;
  if (adding) {
    if (existing) throw new WorkspaceStoreError("CONFLICT", "That evidence already exists.");
    evidence = {
      ...addEvidenceInputSchema.parse(input.data),
      createdBy: ctx.actorAccountId,
      createdAt: ctx.now,
    };
  } else {
    if (!existing) throw new WorkspaceStoreError("NOT_FOUND", "Choose evidence on this outcome.");
    evidence = readEvidence(existing);
    if (evidence.projectId !== projectId || evidence.outcomeId !== outcomeId) {
      throw new WorkspaceStoreError("NOT_FOUND", "Choose evidence on this outcome.");
    }
  }
  const document =
    evidence.kind === "document"
      ? ctx.tx.get("SELECT title, deleted_at FROM documents WHERE id = ?", evidence.documentId)
      : null;
  const metadata =
    document && z.object({ title: z.string(), deleted_at: z.number().nullable() }).parse(document);
  if (adding && evidence.kind === "document" && metadata?.deleted_at !== null) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active Document in this Workspace.");
  }
  if (adding) {
    ctx.tx.run(
      "INSERT INTO project_evidence (id, outcome_id, created_at, value) VALUES (?, ?, ?, ?)",
      id,
      outcomeId,
      ctx.now,
      JSON.stringify(evidence),
    );
  } else {
    ctx.tx.run("DELETE FROM project_evidence WHERE id = ?", id);
  }
  const value = JSON.stringify(
    projectEvidenceEventSchema.parse({
      evidence,
      outcomeSentence: outcome.sentence,
      documentTitle: metadata?.title,
    }),
  );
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
    fromValue: adding ? null : value,
    toValue: adding ? value : null,
  });
  return { evidence };
}
