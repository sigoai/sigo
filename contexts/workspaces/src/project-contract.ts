import { z } from "zod";

import { workspaceColorSchema, type WorkspaceColor } from "./domain/workspace-color.ts";
import { findLinkedProject } from "./project-links.ts";

export const PROJECTS_COLLECTION = "projects";
export const PROJECT_EVENTS_COLLECTION = "project_events";
export const CREATE_PROJECT_MUTATION = "projects.create";
export const UPDATE_PROJECT_MUTATION = "projects.update";
export const DELETE_PROJECT_MUTATION = "projects.delete";
export const RESTORE_PROJECT_MUTATION = "projects.restore";
export const PROJECT_RESTORE_WINDOW_MS: number = 30 * 24 * 60 * 60 * 1000;

export const projectLifecycleInputSchema: z.ZodType<{ id: string }> = z.strictObject({
  id: z.uuid(),
});

export function projectRestoreDeadline(deletedAt: number): number {
  return deletedAt + PROJECT_RESTORE_WINDOW_MS;
}

export function canRestoreProject({
  project,
  accountId,
  role,
  now,
}: {
  project: Pick<WorkspaceProject, "deletedAt" | "deletedBy">;
  accountId: string | null;
  role: "owner" | "member" | "guest";
  now: number;
}): boolean {
  return (
    project.deletedAt !== null &&
    now < projectRestoreDeadline(project.deletedAt) &&
    (role === "owner" ||
      (role === "member" && accountId !== null && accountId === project.deletedBy))
  );
}

export function deletedProjectMessage(
  project: Pick<WorkspaceProject, "name" | "deletedByName">,
): string {
  return project.deletedByName
    ? `${project.name} was deleted by ${project.deletedByName}.`
    : `${project.name} was deleted.`;
}

export const projectStatusSchema: z.ZodEnum<{
  backlog: "backlog";
  planned: "planned";
  in_progress: "in_progress";
  paused: "paused";
  completed: "completed";
  canceled: "canceled";
}> = z.enum(["backlog", "planned", "in_progress", "paused", "completed", "canceled"]);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

export const PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  backlog: "Backlog",
  planned: "Planned",
  in_progress: "In progress",
  paused: "Paused",
  completed: "Completed",
  canceled: "Canceled",
};

const projectNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const projectSummarySchema = z
  .string()
  .trim()
  .max(300)
  .regex(/^[^\p{Cc}\p{Cf}]*$/u);
const projectIconSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{0,47}$/);
const projectTargetDateSchema = z.iso.date();
const projectTimeSchema: z.ZodNumber = z.number().int().nonnegative();
const projectAccountIdSchema: z.ZodString = z.string().min(1).max(128);
const projectBriefMarkdownSchema = z
  .string()
  .max(512 * 1024)
  .refine((value) => new TextEncoder().encode(value).byteLength <= 512 * 1024);

function projectShortId(id: string): string {
  return (id.slice(0, 8) + id.slice(9, 13)).toLowerCase();
}

function normalizeProjectRepository(value: string): string | undefined {
  const scp = /^git@([a-z0-9.-]+):(.+)$/i.exec(value);
  const raw = scp ? `ssh://git@${scp[1]}/${scp[2]}` : value;
  if (!raw.includes("://") && !/^[a-z0-9.-]+(?::[0-9]+)?\//i.test(raw)) return;
  const remote = URL.parse(raw.includes("://") ? raw : `https://${raw}`);
  if (!remote || !["https:", "http:", "ssh:", "git:"].includes(remote.protocol)) return;
  if (
    (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(remote.hostname) && remote.hostname !== "localhost") ||
    remote.password ||
    (remote.username && remote.protocol !== "ssh:") ||
    remote.search ||
    remote.hash
  )
    return;
  const path = remote.pathname.replace(/\/+$/, "").replace(/(?:\.git)+$/i, "");
  if (!/^\/[a-z0-9_-][a-z0-9._-]*(?:\/[a-z0-9_-][a-z0-9._-]*)*$/i.test(path)) return;
  return remote.host + path;
}

export const projectRepositorySchema: z.ZodType<string, string> = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .transform((value, ctx) => {
    const canonical = normalizeProjectRepository(value);
    if (canonical) return canonical;
    ctx.addIssue({ code: "custom", message: "Enter a repository Git remote." });
    return z.NEVER;
  });
export const canonicalProjectRepositorySchema: z.ZodString = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => normalizeProjectRepository(value) === value);

const projectRepositoriesSchema = z
  .array(projectRepositorySchema)
  .max(20)
  .transform((items) => [...new Set(items)]);

export type WorkspaceProject = {
  id: string;
  shortId: string;
  name: string;
  summary: string;
  icon: string | null;
  color: WorkspaceColor;
  briefMarkdown: string;
  status: ProjectStatus;
  leadAccountId: string | null;
  targetDate: string | null;
  repositories: string[];
  createdBy: string | null;
  createdAt: number;
  startedAt: number | null;
  closedAt: number | null;
  deletedAt: number | null;
  deletedBy: string | null;
  deletedByName: string | null;
  updatedAt: number;
};

type ProjectPatch = Pick<
  WorkspaceProject,
  "name" | "summary" | "icon" | "color" | "status" | "leadAccountId" | "targetDate" | "repositories"
>;
type OptionalFields<T> = { [Key in keyof T]?: T[Key] | undefined };

export type CreateProjectInput = Pick<WorkspaceProject, "id" | "name"> &
  OptionalFields<Omit<ProjectPatch, "name"> & Pick<WorkspaceProject, "briefMarkdown">>;
export type UpdateProjectInput = Pick<WorkspaceProject, "id"> & OptionalFields<ProjectPatch>;

export function createWorkspaceProject(
  input: CreateProjectInput,
  actorId: string | null,
  now: number,
): WorkspaceProject {
  return {
    id: input.id,
    shortId: projectShortId(input.id),
    name: input.name,
    summary: input.summary ?? "",
    icon: input.icon ?? null,
    color: input.color ?? "tile-1",
    briefMarkdown: input.briefMarkdown ?? "",
    status: input.status ?? "planned",
    leadAccountId: input.leadAccountId === undefined ? actorId : input.leadAccountId,
    targetDate: input.targetDate ?? null,
    repositories: input.repositories ?? [],
    createdBy: actorId,
    createdAt: now,
    startedAt: input.status === "in_progress" ? now : null,
    closedAt: input.status === "completed" || input.status === "canceled" ? now : null,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
    updatedAt: now,
  };
}

export function updateWorkspaceProject(
  project: WorkspaceProject,
  input: UpdateProjectInput,
  now: number,
): WorkspaceProject {
  const status = input.status ?? project.status;
  const isClosed = status === "completed" || status === "canceled";
  const statusChangedAt = status === project.status ? null : now;
  return {
    ...project,
    name: input.name ?? project.name,
    summary: input.summary ?? project.summary,
    icon: input.icon === undefined ? project.icon : input.icon,
    color: input.color ?? project.color,
    status,
    startedAt: project.startedAt ?? (status === "in_progress" ? statusChangedAt : null),
    closedAt: isClosed ? (project.closedAt ?? statusChangedAt) : null,
    leadAccountId: input.leadAccountId === undefined ? project.leadAccountId : input.leadAccountId,
    targetDate: input.targetDate === undefined ? project.targetDate : input.targetDate,
    repositories: input.repositories ?? project.repositories,
    updatedAt: now,
  };
}

const projectFields = {
  summary: projectSummarySchema,
  icon: projectIconSchema.nullable(),
  color: workspaceColorSchema,
  status: projectStatusSchema,
  leadAccountId: projectAccountIdSchema.nullable(),
  targetDate: projectTargetDateSchema.nullable(),
  repositories: projectRepositoriesSchema,
};

const projectShortIdSchema = z.string().regex(/^[0-9a-f]{12}$/);

const projectRecordSchema = z.strictObject({
  id: z.uuid(),
  shortId: projectShortIdSchema,
  name: projectNameSchema,
  ...projectFields,
  briefMarkdown: z.string(),
  repositories: z.array(canonicalProjectRepositorySchema).max(20),
  createdBy: projectAccountIdSchema.nullable(),
  createdAt: projectTimeSchema,
  updatedAt: projectTimeSchema,
  startedAt: projectTimeSchema.nullable(),
  closedAt: projectTimeSchema.nullable(),
  deletedAt: projectTimeSchema.nullable(),
  deletedBy: projectAccountIdSchema.nullable(),
  deletedByName: z.string().nullable(),
});

/** Validates a Project already normalized for consumers, including the CLI JSON Schema. */
export const canonicalWorkspaceProjectSchema: z.ZodType<WorkspaceProject> = projectRecordSchema;

/** Synced rows ignore unknown fields, so the Service can add one before clients read it (ADR-0090). */
export const workspaceProjectSchema: z.ZodType<WorkspaceProject> = projectRecordSchema
  .strip()
  .extend({
    shortId: projectShortIdSchema.optional(),
    color: projectFields.color.default("tile-1"),
    briefMarkdown: projectRecordSchema.shape.briefMarkdown.default(""),
    createdBy: projectRecordSchema.shape.createdBy.default(null),
    startedAt: projectRecordSchema.shape.startedAt.default(null),
    closedAt: projectRecordSchema.shape.closedAt.default(null),
    deletedAt: projectRecordSchema.shape.deletedAt.default(null),
    deletedBy: projectRecordSchema.shape.deletedBy.default(null),
    deletedByName: projectRecordSchema.shape.deletedByName.default(null),
  })
  .transform((project) => ({ ...project, shortId: project.shortId ?? projectShortId(project.id) }));

export type ProjectEvent = {
  id: string;
  projectId: string;
  kind:
    | "outcome_met"
    | "outcome_reopened"
    | "outcome_updated"
    | "outcome_moved"
    | "outcome_deleted"
    | "outcome_added"
    | "status"
    | "lead"
    | "target_date"
    | "name"
    | "repositories"
    | "deleted"
    | "restored";
  actorAccountId: string | null;
  actorName: string | null;
  /** System lead-clear events keep the former lead's name here, with their Account ID as fallback. */
  fromValue: string | null;
  toValue: string | null;
  createdAt: number;
  /** Orders Project events committed in the same millisecond. */
  ordinal?: number | undefined;
};

export const projectEventSchema: z.ZodType<ProjectEvent> = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  kind: z.enum([
    "outcome_met",
    "outcome_reopened",
    "outcome_updated",
    "outcome_moved",
    "outcome_deleted",
    "outcome_added",
    "status",
    "lead",
    "target_date",
    "name",
    "repositories",
    "deleted",
    "restored",
  ]),
  actorAccountId: projectAccountIdSchema.nullable(),
  actorName: z.string().nullable(),
  fromValue: z.string().nullable(),
  toValue: z.string().nullable(),
  createdAt: projectTimeSchema,
  ordinal: z.number().int().nonnegative().optional(),
});

export const createProjectInputSchema: z.ZodType<CreateProjectInput> = z.strictObject({
  id: z.uuid(),
  name: projectNameSchema,
  ...z.object({ ...projectFields, briefMarkdown: projectBriefMarkdownSchema }).partial().shape,
});

export const updateProjectInputSchema: z.ZodType<UpdateProjectInput> = z
  .strictObject({
    id: z.uuid(),
    ...z.object({ name: projectNameSchema, ...projectFields }).partial().shape,
  })
  .refine(({ id: _id, ...patch }) => Object.keys(patch).length > 0);

const projectOverlayIdentity = { id: z.uuid(), now: projectTimeSchema };
type ProjectOverlayIdentity = {
  id: z.ZodUUID;
  now: typeof projectTimeSchema;
};
export const projectOverlaySchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<
      ProjectOverlayIdentity & {
        kind: z.ZodLiteral<"update">;
        input: typeof updateProjectInputSchema;
      }
    >,
    z.ZodObject<
      ProjectOverlayIdentity & {
        kind: z.ZodLiteral<"delete">;
        actorId: z.ZodNullable<typeof projectAccountIdSchema>;
        actorName: z.ZodNullable<z.ZodString>;
      }
    >,
    z.ZodObject<ProjectOverlayIdentity & { kind: z.ZodLiteral<"restore"> }>,
    z.ZodObject<ProjectOverlayIdentity & { kind: z.ZodLiteral<"auto_start"> }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.object({
    ...projectOverlayIdentity,
    kind: z.literal("update"),
    input: updateProjectInputSchema,
  }),
  z.object({
    ...projectOverlayIdentity,
    kind: z.literal("delete"),
    actorId: projectAccountIdSchema.nullable(),
    actorName: z.string().nullable(),
  }),
  z.object({ ...projectOverlayIdentity, kind: z.literal("restore") }),
  z.object({ ...projectOverlayIdentity, kind: z.literal("auto_start") }),
]);

export type ProjectOverlay = z.infer<typeof projectOverlaySchema>;

export function applyProjectOverlay(
  project: WorkspaceProject,
  overlay: ProjectOverlay,
): WorkspaceProject {
  const now = overlay.now;
  const updatedAt = Math.max(now, project.updatedAt);
  if (overlay.kind === "restore") {
    if (project.deletedAt === null) return project;
    return { ...project, deletedAt: null, deletedBy: null, deletedByName: null, updatedAt };
  }
  if (project.deletedAt !== null) return project;
  switch (overlay.kind) {
    case "update":
      return { ...updateWorkspaceProject(project, overlay.input, now), updatedAt };
    case "delete":
      return {
        ...project,
        deletedAt: now,
        deletedBy: overlay.actorId,
        deletedByName: overlay.actorName,
        updatedAt,
      };
    case "auto_start":
      if (project.status !== "backlog" && project.status !== "planned") return project;
      return {
        ...updateWorkspaceProject(project, { id: project.id, status: "in_progress" }, now),
        updatedAt,
      };
  }
}

export const projectMutationResultSchema: z.ZodType<{ project: WorkspaceProject }> = z.object({
  project: workspaceProjectSchema,
});

const projectStatusOrder: Readonly<Record<ProjectStatus, number>> = {
  in_progress: 0,
  planned: 1,
  backlog: 2,
  paused: 3,
  completed: 4,
  canceled: 5,
};

export function sortWorkspaceProjects(projects: readonly WorkspaceProject[]): WorkspaceProject[] {
  return [...projects].sort(
    (a, b) =>
      projectStatusOrder[a.status] - projectStatusOrder[b.status] ||
      (a.targetDate ?? "9999-99-99").localeCompare(b.targetDate ?? "9999-99-99") ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

export function matchingWorkspaceProjects(
  projects: readonly WorkspaceProject[],
  reference: string,
): WorkspaceProject[] {
  const normalized = reference.toLowerCase();
  const exact = findLinkedProject(projects, normalized);
  if (exact) return [exact];
  const matchingNames = projects.filter((project) => project.name.toLowerCase() === normalized);
  const active = matchingNames.filter((project) => project.deletedAt === null);
  return active.length ? active : matchingNames;
}
