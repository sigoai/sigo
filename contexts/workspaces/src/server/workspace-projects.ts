import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  CREATE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
  createProjectInputSchema,
  createWorkspaceProject,
  updateProjectInputSchema,
  updateWorkspaceProject,
  workspaceProjectSchema,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  WorkspaceStoreError,
  type WorkspaceContentModule,
  type WorkspaceHookContext,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel.ts";

const projectColumns = `
  id, name, summary, icon, status, lead_account_id AS leadAccountId,
  target_date AS targetDate, repositories, created_at AS createdAt, updated_at AS updatedAt
`;
const projectResultRow = z.looseObject({
  repositories: z.string().transform((value): unknown => JSON.parse(value)),
});

function readStoredProject(raw: unknown): WorkspaceProject {
  return workspaceProjectSchema.parse(projectResultRow.parse(raw));
}

function assertValidLead(ctx: WorkspaceMutationContext, lead: string | null): void {
  if (lead === null) return;
  const member = ctx.getMember(lead);
  if (!member || member.role === "guest")
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Project lead must be a Workspace Owner or Member.",
    );
}

function emitProject(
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

function handleCreateProject(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { project: WorkspaceProject } {
  const input = createProjectInputSchema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project fields.");
  const project = createWorkspaceProject(input.data, ctx.actorAccountId, ctx.now);
  assertValidLead(ctx, project.leadAccountId);
  if (ctx.tx.get("SELECT 1 FROM projects WHERE id = ?", project.id))
    throw new WorkspaceStoreError("CONFLICT", "A Project already uses that ID.");
  ctx.tx.run(
    `INSERT INTO projects (
      id, name, summary, icon, status, lead_account_id, target_date, repositories, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    project.id,
    project.name,
    project.summary,
    project.icon,
    project.status,
    project.leadAccountId,
    project.targetDate,
    JSON.stringify(project.repositories),
    project.createdAt,
    project.updatedAt,
  );
  emitProject(ctx, project);
  return { project };
}

function handleUpdateProject(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { project: WorkspaceProject } {
  const input = updateProjectInputSchema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project fields.");
  const { id, leadAccountId } = input.data;
  const existing = ctx.tx.get(`SELECT ${projectColumns} FROM projects WHERE id = ?`, id);
  if (!existing) throw new WorkspaceStoreError("NOT_FOUND", "No Project matches that ID.");
  if (leadAccountId !== undefined) assertValidLead(ctx, leadAccountId);
  const previous = readStoredProject(existing);
  const project = updateWorkspaceProject(previous, input.data, ctx.now);
  ctx.tx.run(
    `UPDATE projects SET name = ?, summary = ?, icon = ?, status = ?, lead_account_id = ?,
       target_date = ?, repositories = ?, updated_at = ? WHERE id = ?`,
    project.name,
    project.summary,
    project.icon,
    project.status,
    project.leadAccountId,
    project.targetDate,
    JSON.stringify(project.repositories),
    project.updatedAt,
    id,
  );
  emitProject(ctx, project);
  return { project };
}

function readProjects(tx: SqliteExecutor): WorkspaceProject[] {
  return tx.all(`SELECT ${projectColumns} FROM projects ORDER BY id`).map(readStoredProject);
}

async function clearProjectLead(ctx: WorkspaceHookContext, accountId: string): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const projects = system.tx
      .all(`SELECT ${projectColumns} FROM projects WHERE lead_account_id = ?`, accountId)
      .map(readStoredProject);
    if (!projects.length) return;
    system.tx.run(
      "UPDATE projects SET lead_account_id = NULL, updated_at = ? WHERE lead_account_id = ?",
      system.now,
      accountId,
    );
    for (const project of projects)
      emitProject(system, { ...project, leadAccountId: null, updatedAt: system.now });
  });
}

export function createProjectsWorkspaceModule(): WorkspaceContentModule {
  return {
    name: "projects",
    migrations: {
      namespace: "projects",
      prefix: "project_",
      primaryTable: PROJECTS_COLLECTION,
      migrations: [
        {
          version: 1,
          name: "create_project_items",
          sql: `
          CREATE TABLE project_items (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            summary TEXT NOT NULL,
            icon TEXT,
            status TEXT NOT NULL,
            lead_account_id TEXT,
            target_date TEXT,
            repositories TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX project_items_lead ON project_items (lead_account_id);
        `,
        },
        {
          version: 2,
          name: "rename_project_items_to_projects",
          sql: `
            ALTER TABLE project_items RENAME TO projects;
            DROP INDEX project_items_lead;
            CREATE INDEX project_lead_idx ON projects (lead_account_id);
          `,
        },
      ],
    },
    mutations: {
      [CREATE_PROJECT_MUTATION]: handleCreateProject,
      [UPDATE_PROJECT_MUTATION]: handleUpdateProject,
    },
    readSnapshot: (tx) => [{ collection: PROJECTS_COLLECTION, items: readProjects(tx) }],
    hooks: {
      onMemberRemoved: (ctx, { accountId }) => clearProjectLead(ctx, accountId),
      onMemberRoleChanged: async (ctx, { accountId, nextRole }) => {
        if (nextRole === "guest") await clearProjectLead(ctx, accountId);
      },
    },
  };
}
