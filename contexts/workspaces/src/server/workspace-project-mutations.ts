import {
  canManageProject,
  createProjectInputSchema,
  createWorkspaceProject,
  deletedProjectMessage,
  projectLifecycleInputSchema,
  projectGoalError,
  projectRestoreDeadline,
  updateProjectInputSchema,
  updateWorkspaceProject,
  type WorkspaceProject,
} from "../project-contract.ts";
import { isProjectManagement, isRestrictedProjectCreation } from "../project-permissions.ts";
import {
  assertValidLead,
  emitProject,
  readActiveProject,
  readProject,
  writeProjectEvent,
  writeProjectPropertyEvents,
  type ProjectWriteContext,
} from "./workspace-project-rows.ts";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "./workspace-store-kernel.ts";

// Project mutations: create, update, delete/restore lifecycle, and Task-triggered start.

function requirePerson(via: string | undefined): void {
  if (via !== undefined) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "A person must manage the Project. Ask the Project lead or a Workspace Owner.",
    );
  }
}

function requireProjectManager(
  ctx: WorkspaceMutationContext,
  project: WorkspaceProject,
  via: string | undefined,
): void {
  requirePerson(via);
  if (!canManageProject({ project, accountId: ctx.actorAccountId, role: ctx.actorRole })) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the Project lead or a Workspace Owner can do this.",
    );
  }
}

function validateGoalWrite(ctx: WorkspaceMutationContext, summary: string | undefined) {
  // v8 allowed free-form summaries. The two-sentence rule applies to new v9 goals only.
  if (ctx.contractVersion < 9 || summary === undefined) return;
  const error = projectGoalError(summary);
  if (error) throw new WorkspaceStoreError("INVALID_MUTATION", error);
}

export function handleCreateProject(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { project: WorkspaceProject } {
  const input = createProjectInputSchema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project fields.");
  validateGoalWrite(ctx, input.data.summary);
  if (isRestrictedProjectCreation(input.data)) requirePerson(input.data.via);
  const project = createWorkspaceProject(input.data, ctx.actorAccountId, ctx.now);
  assertValidLead(ctx, project.leadAccountId);
  if (ctx.hasPendingEntityPurge("project", project.id)) {
    throw new WorkspaceStoreError("CONFLICT", "That Project ID is still being purged.");
  }
  if (
    ctx.tx.get("SELECT 1 FROM projects WHERE id = ? OR short_id = ?", project.id, project.shortId)
  )
    throw new WorkspaceStoreError("CONFLICT", "A Project already uses that ID prefix.");
  ctx.tx.run(
    `INSERT INTO projects (
      id, short_id, name, summary, icon, color, status, lead_account_id,
      target_date, repositories, created_by, created_at, updated_at, started_at, closed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    project.id,
    project.shortId,
    project.name,
    project.summary,
    project.icon,
    project.color,
    project.status,
    project.leadAccountId,
    project.targetDate,
    JSON.stringify(project.repositories),
    project.createdBy,
    project.createdAt,
    project.updatedAt,
    project.startedAt,
    project.closedAt,
  );
  emitProject(ctx, project);
  writeProjectPropertyEvents(ctx, null, project);
  return { project };
}

/** Saves a Project's mutable state and publishes the row in the caller's transaction. */
export function persistProjectUpdate(ctx: ProjectWriteContext, project: WorkspaceProject): void {
  ctx.tx.run(
    `UPDATE projects SET name = ?, summary = ?, icon = ?, color = ?,
      status = ?, lead_account_id = ?, target_date = ?, repositories = ?, updated_at = ?,
      started_at = ?, closed_at = ?
      WHERE id = ?`,
    project.name,
    project.summary,
    project.icon,
    project.color,
    project.status,
    project.leadAccountId,
    project.targetDate,
    JSON.stringify(project.repositories),
    project.updatedAt,
    project.startedAt,
    project.closedAt,
    project.id,
  );
  emitProject(ctx, project);
}

/** Starts an eligible Project inside the transaction that started its Task. */
export function startProjectForTask(ctx: ProjectWriteContext, projectId: string): void {
  const project = readActiveProject(ctx.tx, projectId);
  if (!project || project.status !== "planned") return;
  const updated = updateWorkspaceProject(
    project,
    { id: projectId, status: "in_progress" },
    ctx.now,
  );
  persistProjectUpdate(ctx, updated);
  writeProjectEvent(ctx, {
    projectId,
    kind: "status",
    actorAccountId: null,
    actorName: null,
    fromValue: project.status,
    toValue: updated.status,
  });
}

export function handleUpdateProject(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { project: WorkspaceProject } {
  const input = updateProjectInputSchema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project fields.");
  const { id, leadAccountId } = input.data;
  const previous = readProject(ctx.tx, id);
  if (!previous) throw new WorkspaceStoreError("NOT_FOUND", "No Project matches that ID.");
  if (previous.deletedAt !== null) {
    throw new WorkspaceStoreError("CONFLICT", deletedProjectMessage(previous));
  }
  if (isProjectManagement(input.data)) {
    requireProjectManager(ctx, previous, input.data.via);
  }
  if (input.data.summary !== previous.summary) validateGoalWrite(ctx, input.data.summary);
  if (leadAccountId !== undefined) assertValidLead(ctx, leadAccountId);
  const project = updateWorkspaceProject(previous, input.data, ctx.now);
  persistProjectUpdate(ctx, project);
  writeProjectPropertyEvents(ctx, previous, project);
  return { project };
}

export function projectPurgeAlarmOwner(id: string): string {
  return `projects:purge:${id}`;
}

export function handleProjectLifecycle(
  ctx: WorkspaceMutationContext,
  raw: unknown,
  kind: "deleted" | "restored",
): { project: WorkspaceProject } {
  const input = projectLifecycleInputSchema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project ID.");
  const previous = readProject(ctx.tx, input.data.id);
  if (!previous) throw new WorkspaceStoreError("NOT_FOUND", "No Project matches that ID.");

  requireProjectManager(ctx, previous, input.data.via);
  const deleting = kind === "deleted";
  if (deleting) {
    if (previous.deletedAt !== null) {
      throw new WorkspaceStoreError("CONFLICT", deletedProjectMessage(previous));
    }
    ctx.scheduleAlarm(projectPurgeAlarmOwner(previous.id), projectRestoreDeadline(ctx.now));
  } else {
    const { deletedAt } = previous;
    if (deletedAt === null) throw new WorkspaceStoreError("CONFLICT", "Project is not deleted.");
    if (ctx.now >= projectRestoreDeadline(deletedAt)) {
      throw new WorkspaceStoreError("CONFLICT", "Project restore window has expired.");
    }
    ctx.cancelAlarm(projectPurgeAlarmOwner(previous.id));
  }

  const project: WorkspaceProject = {
    ...previous,
    deletedAt: deleting ? ctx.now : null,
    deletedBy: deleting ? ctx.actorAccountId : null,
    deletedByName: deleting ? ctx.actorName : null,
    updatedAt: ctx.now,
  };
  ctx.tx.run(
    "UPDATE projects SET deleted_at = ?, deleted_by = ?, deleted_by_name = ?, updated_at = ? WHERE id = ?",
    project.deletedAt,
    project.deletedBy,
    project.deletedByName,
    project.updatedAt,
    project.id,
  );
  emitProject(ctx, project);
  writeProjectEvent(ctx, {
    projectId: project.id,
    kind,
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: null,
  });
  ctx.emitLifecycleEvent({
    kind: deleting ? "entity_deleted" : "entity_restored",
    workspaceId: ctx.workspaceId,
    entityType: "project",
    entityId: project.id,
    actorAccountId: ctx.actorAccountId,
    now: ctx.now,
  });
  return { project };
}
