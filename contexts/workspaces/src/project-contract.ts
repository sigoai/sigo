import { z } from "zod";

import { workspaceColorSchema, type WorkspaceColor } from "./domain/workspace-color.ts";
import { findLinkedProject } from "./project-links.ts";

export const PROJECTS_COLLECTION = "projects";
export const PROJECT_EVENTS_COLLECTION = "project_events";
export const CREATE_PROJECT_MUTATION = "projects.create";
export const UPDATE_PROJECT_MUTATION = "projects.update";
export const DELETE_PROJECT_MUTATION = "projects.delete";
export const RESTORE_PROJECT_MUTATION = "projects.restore";
export {
  PROJECT_RESTORE_WINDOW_MS,
  canManageProject,
  canRestoreProject,
  projectRestoreDeadline,
} from "./project-permissions.ts";

const projectAttribution = {
  via: z
    .string()
    .max(100)
    .refine((via) => via.trim().length > 0 && !/[\r\n\v\f\u0085\u2028\u2029]/u.test(via))
    .optional(),
};
type ProjectAttribution = { via?: string | undefined };

export const projectLifecycleInputSchema: z.ZodType<{ id: string } & ProjectAttribution> =
  z.strictObject({
    ...projectAttribution,
    id: z.uuid(),
  });

export function deletedProjectMessage(
  project: Pick<WorkspaceProject, "name" | "deletedByName">,
): string {
  return project.deletedByName
    ? `${project.name} was deleted by ${project.deletedByName}.`
    : `${project.name} was deleted.`;
}

export const projectStatusSchema: z.ZodEnum<{
  planned: "planned";
  in_progress: "in_progress";
  paused: "paused";
  completed: "completed";
  canceled: "canceled";
}> = z.enum(["planned", "in_progress", "paused", "completed", "canceled"]);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

export const PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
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
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export function projectGoalSentences(summary: string): Intl.Segments {
  return sentences.segment(summary);
}

export function projectGoalError(summary: string): string | undefined {
  if (!summary) return;
  if (/[\p{Cc}\p{Cf}]/u.test(summary)) {
    return "Remove control or format characters, including those in joined emoji.";
  }
  if (!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(summary)) {
    return "Write a goal with visible characters.";
  }
  if ([...projectGoalSentences(summary)].length > 2) {
    return "Keep the goal to two sentences.";
  }
}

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

export type CreateProjectInput = ProjectAttribution &
  Pick<WorkspaceProject, "id" | "name"> &
  OptionalFields<Omit<ProjectPatch, "name">>;
export type UpdateProjectInput = ProjectAttribution &
  Pick<WorkspaceProject, "id"> &
  OptionalFields<ProjectPatch>;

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

export const pinnedProjectSchema: z.ZodObject<
  {
    id: z.ZodUUID;
    name: z.ZodString;
    shortId: z.ZodString;
    icon: z.ZodNullable<z.ZodString>;
    color: typeof workspaceColorSchema;
  },
  z.core.$strict
> = projectRecordSchema.pick({ id: true, name: true, shortId: true, icon: true, color: true });
export type PinnedProject = z.infer<typeof pinnedProjectSchema>;

/** Validates a Project already normalized for consumers, including the CLI JSON Schema. */
export const canonicalWorkspaceProjectSchema: z.ZodType<WorkspaceProject> = projectRecordSchema;

/** Synced rows ignore unknown fields, so the Service can add one before clients read it (ADR-0090). */
export const workspaceProjectSchema: z.ZodType<WorkspaceProject> = projectRecordSchema
  .strip()
  .extend({
    shortId: projectShortIdSchema.optional(),
    color: projectFields.color.default("tile-1"),
    createdBy: projectRecordSchema.shape.createdBy.default(null),
    startedAt: projectRecordSchema.shape.startedAt.default(null),
    closedAt: projectRecordSchema.shape.closedAt.default(null),
    deletedAt: projectRecordSchema.shape.deletedAt.default(null),
    deletedBy: projectRecordSchema.shape.deletedBy.default(null),
    deletedByName: projectRecordSchema.shape.deletedByName.default(null),
  })
  .transform((project) => ({ ...project, shortId: project.shortId ?? projectShortId(project.id) }));

const projectEventKinds = [
  "decision_added",
  "decision_updated",
  "decision_taken_back",
  "decision_restored",
  "evidence_added",
  "evidence_removed",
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
  "goal",
  "repositories",
  "deleted",
  "restored",
] as const;

export type ProjectEvent = {
  id: string;
  projectId: string;
  kind: (typeof projectEventKinds)[number];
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
  kind: z.enum(projectEventKinds),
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
  ...projectAttribution,
  ...z.object(projectFields).partial().shape,
});

export const updateProjectInputSchema: z.ZodType<UpdateProjectInput> = z
  .strictObject({
    id: z.uuid(),
    ...projectAttribution,
    ...z.object({ name: projectNameSchema, ...projectFields }).partial().shape,
  })
  .refine(({ id: _id, via: _via, ...patch }) => Object.keys(patch).length > 0);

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
      if (project.status !== "planned") return project;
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
  paused: 2,
  completed: 3,
  canceled: 4,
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
