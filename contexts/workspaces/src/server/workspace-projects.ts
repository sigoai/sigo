import { markdownFitsCollabStateLimit } from "@sigo/collab/schema";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { uuidv7 } from "../domain/uuidv7.ts";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECT_RESTORE_WINDOW_MS,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
  canRestoreProject,
  createProjectInputSchema,
  deletedProjectMessage,
  createWorkspaceProject,
  projectEventSchema,
  projectLifecycleInputSchema,
  projectRestoreDeadline,
  updateProjectInputSchema,
  updateWorkspaceProject,
  workspaceProjectSchema,
  type ProjectEvent,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  projectLinkLookupSchema,
  projectLinkReference,
  RESOLVE_PROJECT_LINK_QUERY,
} from "../project-links.ts";
import {
  WorkspaceStoreError,
  type WorkspaceContentModule,
  type WorkspaceHookContext,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel.ts";

const projectColumns = `
  id, short_id AS shortId, name, summary, icon, color, brief_markdown AS briefMarkdown,
  status, lead_account_id AS leadAccountId, target_date AS targetDate, repositories,
  created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt,
  started_at AS startedAt, closed_at AS closedAt, deleted_at AS deletedAt,
  deleted_by AS deletedBy, deleted_by_name AS deletedByName
`;
const projectResultRow = z.looseObject({
  repositories: z.string().transform((value): unknown => JSON.parse(value)),
});

function readStoredProject(raw: unknown): WorkspaceProject {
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

type ProjectWriteContext = Pick<WorkspaceSystemTxContext, "tx" | "now" | "emitChange">;

/** Inserts a Project event and its replica change in the caller's transaction. */
export function writeProjectEvent(
  ctx: ProjectWriteContext,
  input: Omit<ProjectEvent, "id" | "createdAt">,
): void {
  const event: ProjectEvent = { ...input, id: uuidv7(ctx.now), createdAt: ctx.now };
  ctx.tx.run(
    `INSERT INTO project_events (
      id, project_id, kind, actor_account_id, actor_name, from_value, to_value, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    event.id,
    event.projectId,
    event.kind,
    event.actorAccountId,
    event.actorName,
    event.fromValue,
    event.toValue,
    event.createdAt,
  );
  ctx.emitChange({
    collection: PROJECT_EVENTS_COLLECTION,
    op: "upsert",
    entityId: event.id,
    payload: event,
  });
}

function writeProjectPropertyEvents(
  ctx: WorkspaceMutationContext,
  previous: WorkspaceProject | null,
  project: WorkspaceProject,
): void {
  const fields: [ProjectEvent["kind"], string | null, string | null][] = [
    ["status", previous?.status ?? null, project.status],
    ["lead", previous?.leadAccountId ?? null, project.leadAccountId],
    ["target_date", previous?.targetDate ?? null, project.targetDate],
    ["name", previous?.name ?? null, project.name],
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
      fromValue,
      toValue,
    });
  }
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
  if (project.briefMarkdown && !markdownFitsCollabStateLimit(project.briefMarkdown)) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Project brief exceeds the 512 KB collaboration limit.",
    );
  }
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
      id, short_id, name, summary, icon, color, brief_markdown, status, lead_account_id,
      target_date, repositories, created_by, created_at, updated_at, started_at, closed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    project.id,
    project.shortId,
    project.name,
    project.summary,
    project.icon,
    project.color,
    project.briefMarkdown,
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
    `UPDATE projects SET name = ?, summary = ?, icon = ?, color = ?, brief_markdown = ?,
      status = ?, lead_account_id = ?, target_date = ?, repositories = ?, updated_at = ?,
      started_at = ?, closed_at = ?
      WHERE id = ?`,
    project.name,
    project.summary,
    project.icon,
    project.color,
    project.briefMarkdown,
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
  if (!project || (project.status !== "backlog" && project.status !== "planned")) return;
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

function handleUpdateProject(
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
  if (leadAccountId !== undefined) assertValidLead(ctx, leadAccountId);
  const project = updateWorkspaceProject(previous, input.data, ctx.now);
  persistProjectUpdate(ctx, project);
  writeProjectPropertyEvents(ctx, previous, project);
  return { project };
}

function projectPurgeAlarmOwner(id: string): string {
  return `projects:purge:${id}`;
}

function handleProjectLifecycle(
  ctx: WorkspaceMutationContext,
  raw: unknown,
  kind: "deleted" | "restored",
): { project: WorkspaceProject } {
  const input = projectLifecycleInputSchema.safeParse(raw);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project ID.");
  const previous = readProject(ctx.tx, input.data.id);
  if (!previous) throw new WorkspaceStoreError("NOT_FOUND", "No Project matches that ID.");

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
    if (
      !canRestoreProject({
        project: previous,
        accountId: ctx.actorAccountId,
        role: ctx.actorRole,
        now: ctx.now,
      })
    ) {
      throw new WorkspaceStoreError(
        "FORBIDDEN",
        "Only the person who deleted this Project or the Workspace Owner can restore it.",
      );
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

const entityIdRow = z.object({ id: z.string() });

async function purgeExpiredProjects(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const rows = system.tx.all(
      "SELECT id FROM projects WHERE deleted_at <= ?",
      system.now - PROJECT_RESTORE_WINDOW_MS,
    );
    for (const raw of rows) {
      const { id } = entityIdRow.parse(raw);
      system.clearProjectReferences(id);
      for (const row of system.tx.all("SELECT id FROM project_events WHERE project_id = ?", id)) {
        system.emitChange({
          collection: PROJECT_EVENTS_COLLECTION,
          op: "delete",
          entityId: entityIdRow.parse(row).id,
          payload: null,
        });
      }
      system.tx.run("DELETE FROM project_events WHERE project_id = ?", id);
      system.tx.run("DELETE FROM projects WHERE id = ?", id);
      system.emitChange({
        collection: PROJECTS_COLLECTION,
        op: "delete",
        entityId: id,
        payload: null,
      });
      system.cancelAlarm(projectPurgeAlarmOwner(id));
      system.emitLifecycleEvent({
        kind: "entity_purged",
        workspaceId: system.workspaceId,
        entityType: "project",
        entityId: id,
        actorAccountId: null,
        now: system.now,
      });
    }
  });
}

function readProjects(tx: SqliteExecutor): WorkspaceProject[] {
  return tx.all(`SELECT ${projectColumns} FROM projects ORDER BY id`).map(readStoredProject);
}

async function clearProjectLead(
  ctx: WorkspaceHookContext,
  accountId: string,
  previousName: string | null,
): Promise<void> {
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
    for (const project of projects) {
      emitProject(system, { ...project, leadAccountId: null, updatedAt: system.now });
      writeProjectEvent(system, {
        projectId: project.id,
        kind: "lead",
        actorAccountId: null,
        actorName: null,
        fromValue: previousName ?? accountId,
        toValue: null,
      });
    }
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
        {
          version: 3,
          name: "add_project_lifecycle_and_events",
          sql: `
            ALTER TABLE projects ADD COLUMN short_id TEXT NOT NULL DEFAULT '';
            UPDATE projects SET short_id = lower(substr(id, 1, 8) || substr(id, 10, 4));
            -- Keep the first legacy ID per prefix. Assign the rest unused 12-digit hex values.
            -- With N rows there are at least as many free values in [0, N) as duplicate rows.
            WITH RECURSIVE
              ranked_projects AS (
                SELECT id, row_number() OVER (PARTITION BY short_id ORDER BY id) AS prefix_position
                FROM projects
              ),
              collisions AS (
                SELECT id, row_number() OVER (ORDER BY id) AS slot
                FROM ranked_projects WHERE prefix_position > 1
              ),
              candidates(value) AS (
                SELECT 0 WHERE EXISTS (SELECT 1 FROM collisions)
                UNION ALL
                SELECT value + 1 FROM candidates WHERE value + 1 < (SELECT count(*) FROM projects)
              ),
              available AS (
                SELECT printf('%012x', value) AS short_id, row_number() OVER (ORDER BY value) AS slot
                FROM candidates
                WHERE printf('%012x', value) NOT IN (SELECT short_id FROM projects)
              )
            UPDATE projects SET short_id = available.short_id
            FROM collisions JOIN available USING (slot)
            WHERE projects.id = collisions.id;
            CREATE UNIQUE INDEX project_short_id_idx ON projects (short_id);
            ALTER TABLE projects ADD COLUMN color TEXT NOT NULL DEFAULT 'tile-1';
            ALTER TABLE projects ADD COLUMN brief_markdown TEXT NOT NULL DEFAULT '';
            ALTER TABLE projects ADD COLUMN created_by TEXT;
            ALTER TABLE projects ADD COLUMN started_at INTEGER;
            ALTER TABLE projects ADD COLUMN closed_at INTEGER;
            ALTER TABLE projects ADD COLUMN deleted_at INTEGER;
            ALTER TABLE projects ADD COLUMN deleted_by TEXT;
            ALTER TABLE projects ADD COLUMN deleted_by_name TEXT;
            CREATE TABLE project_events (
              id TEXT PRIMARY KEY,
              project_id TEXT NOT NULL REFERENCES projects(id),
              kind TEXT NOT NULL,
              actor_account_id TEXT,
              actor_name TEXT,
              from_value TEXT,
              to_value TEXT,
              created_at INTEGER NOT NULL
            );
            CREATE INDEX project_event_time_idx ON project_events (project_id, created_at DESC, id DESC);
          `,
        },
        {
          version: 4,
          name: "index_deleted_projects",
          sql: "CREATE INDEX project_deleted_at_idx ON projects (deleted_at) WHERE deleted_at IS NOT NULL",
        },
      ],
    },
    mutations: {
      [CREATE_PROJECT_MUTATION]: handleCreateProject,
      [UPDATE_PROJECT_MUTATION]: handleUpdateProject,
      [DELETE_PROJECT_MUTATION]: (ctx, payload) => handleProjectLifecycle(ctx, payload, "deleted"),
      [RESTORE_PROJECT_MUTATION]: (ctx, payload) =>
        handleProjectLifecycle(ctx, payload, "restored"),
    },
    queries: {
      [RESOLVE_PROJECT_LINK_QUERY]: ({ store }, input) => {
        const lookup = projectLinkLookupSchema.parse(input);
        const row =
          lookup.by === "id"
            ? store.get(`SELECT ${projectColumns} FROM projects WHERE id = ?`, lookup.value)
            : store.get(`SELECT ${projectColumns} FROM projects WHERE short_id = ?`, lookup.value);
        return row ? projectLinkReference(readStoredProject(row)) : null;
      },
    },
    readSnapshot: (tx) => [
      { collection: PROJECTS_COLLECTION, items: readProjects(tx) },
      {
        collection: PROJECT_EVENTS_COLLECTION,
        items: tx
          .all(`SELECT id, project_id AS projectId, kind, actor_account_id AS actorAccountId,
            actor_name AS actorName, from_value AS fromValue, to_value AS toValue, created_at AS createdAt
            FROM project_events ORDER BY project_id, created_at DESC, id DESC`)
          .map((row) => projectEventSchema.parse(row)),
      },
    ],
    bodyAdapters: [
      {
        entityType: "project",
        getBodyState(tx, id, kind) {
          const project = kind === "brief" ? readProject(tx, id) : null;
          return {
            exists: project !== null,
            deleted: project !== null && project.deletedAt !== null,
            seedMarkdown: project?.briefMarkdown || null,
          };
        },
        applyBodyMarkdownSnapshot(ctx, { entityId, bodyKind, markdown }) {
          if (bodyKind !== "brief") return;
          const project = readProject(ctx.tx, entityId);
          if (!project || project.deletedAt !== null || project.briefMarkdown === markdown) return;
          const updated = { ...project, briefMarkdown: markdown, updatedAt: ctx.now };
          ctx.tx.run(
            "UPDATE projects SET brief_markdown = ?, updated_at = ? WHERE id = ?",
            updated.briefMarkdown,
            updated.updatedAt,
            updated.id,
          );
          emitProject(ctx, updated);
        },
      },
    ],
    onAlarm: purgeExpiredProjects,
    hooks: {
      onMemberRemoved: (ctx, { accountId, previousName }) =>
        clearProjectLead(ctx, accountId, previousName),
      onMemberRoleChanged: async (ctx, { accountId, nextRole, previousName }) => {
        if (nextRole === "guest") await clearProjectLead(ctx, accountId, previousName);
      },
    },
  };
}
