import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { uuidv7 } from "../domain/uuidv7.ts";
import {
  PROJECT_EVENTS_COLLECTION,
  PROJECTS_COLLECTION,
  projectEventSchema,
  workspaceProjectSchema,
  type ProjectEvent,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel.ts";

// Project row reads and change/event emission shared by the Project mutations and lifecycle hooks.

export const projectColumns = `
  id, short_id AS shortId, name, summary, icon, color,
  status, lead_account_id AS leadAccountId, target_date AS targetDate, repositories,
  created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt,
  started_at AS startedAt, closed_at AS closedAt, deleted_at AS deletedAt,
  deleted_by AS deletedBy, deleted_by_name AS deletedByName
`;
const projectResultRow = z.looseObject({
  repositories: z.string().transform((value): unknown => JSON.parse(value)),
});

export function readStoredProject(raw: unknown): WorkspaceProject {
  return workspaceProjectSchema.parse(projectResultRow.parse(raw));
}

export function readProject(tx: SqliteExecutor, id: string): WorkspaceProject | null {
  const raw = tx.get(`SELECT ${projectColumns} FROM projects WHERE id = ?`, id);
  return raw ? readStoredProject(raw) : null;
}

export function readActiveProject(tx: SqliteExecutor, id: string): WorkspaceProject | null {
  const project = readProject(tx, id);
  return project?.deletedAt === null ? project : null;
}

export type ProjectWriteContext = Pick<
  WorkspaceSystemTxContext,
  "tx" | "now" | "emitChange" | "nextCounter"
>;

/** Inserts a Project event and its replica change in the caller's transaction. */
export function writeProjectEvent(
  ctx: ProjectWriteContext,
  input: Omit<ProjectEvent, "id" | "createdAt" | "ordinal">,
): void {
  const ordinal = ctx.nextCounter("project_event");
  const event: ProjectEvent = { ...input, id: uuidv7(ctx.now), createdAt: ctx.now, ordinal };
  ctx.tx.run(
    `INSERT INTO project_events (
      id, project_id, kind, actor_account_id, actor_name, from_value, to_value, created_at, ordinal, details
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    event.id,
    event.projectId,
    event.kind,
    event.actorAccountId,
    event.actorName,
    event.fromValue,
    event.toValue,
    event.createdAt,
    ordinal,
    event.details ? JSON.stringify(event.details) : null,
  );
  ctx.emitChange({
    collection: PROJECT_EVENTS_COLLECTION,
    op: "upsert",
    entityId: event.id,
    payload: event,
  });
}

export function writeProjectPropertyEvents(
  ctx: WorkspaceMutationContext,
  previous: WorkspaceProject | null,
  project: WorkspaceProject,
): void {
  const fields: [ProjectEvent["kind"], string | null, string | null][] = [
    ["status", previous?.status ?? null, project.status],
    ["lead", previous?.leadAccountId ?? null, project.leadAccountId],
    ["target_date", previous?.targetDate ?? null, project.targetDate],
    ["name", previous?.name ?? null, project.name],
    ["goal", previous?.summary ?? null, previous || project.summary ? project.summary : null],
    [
      "repositories",
      previous && JSON.stringify(previous.repositories),
      previous || project.repositories.length > 0 ? JSON.stringify(project.repositories) : null,
    ],
  ];
  for (const [kind, fromValue, toValue] of fields) {
    if (fromValue === toValue) continue;
    writeProjectEvent(ctx, {
      projectId: project.id,
      kind,
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      ...(kind === "lead" && {
        details: {
          kind: "lead",
          fromName: fromValue ? (ctx.getMember(fromValue)?.name ?? null) : null,
          toName: toValue ? (ctx.getMember(toValue)?.name ?? null) : null,
        },
      }),
      fromValue,
      toValue,
    });
  }
}

export function assertValidLead(ctx: WorkspaceMutationContext, lead: string | null): void {
  if (lead === null) return;
  const member = ctx.getMember(lead);
  if (!member || member.role === "guest")
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Project lead must be a Workspace Owner or Member.",
    );
}

export function emitProject(
  ctx: Pick<WorkspaceSystemTxContext, "emitChange">,
  project: WorkspaceProject,
): void {
  ctx.emitChange({
    collection: PROJECTS_COLLECTION,
    op: "upsert",
    entityId: project.id,
    payload: project,
  });
}

export function readProjects(tx: SqliteExecutor): WorkspaceProject[] {
  return tx.all(`SELECT ${projectColumns} FROM projects ORDER BY id`).map(readStoredProject);
}

export function readProjectEvents(tx: SqliteExecutor): ProjectEvent[] {
  return tx
    .all(`SELECT id, project_id AS projectId, kind, actor_account_id AS actorAccountId,
      actor_name AS actorName, from_value AS fromValue, to_value AS toValue, created_at AS createdAt, ordinal, details
      FROM project_events ORDER BY project_id, created_at DESC, ordinal DESC, id DESC`)
    .map(({ details, ...row }) =>
      projectEventSchema.parse({
        ...row,
        ...(typeof details === "string" && { details: JSON.parse(details) }),
      }),
    );
}
