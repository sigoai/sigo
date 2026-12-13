import { z } from "zod";

export const PROJECTS_COLLECTION = "projects";
export const CREATE_PROJECT_MUTATION = "projects.create";
export const UPDATE_PROJECT_MUTATION = "projects.update";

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

const projectRepositorySchema = z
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
const projectRepositoriesSchema = z
  .array(projectRepositorySchema)
  .max(20)
  .transform((items) => [...new Set(items)]);

export type WorkspaceProject = {
  id: string;
  name: string;
  summary: string;
  icon: string | null;
  status: ProjectStatus;
  leadAccountId: string | null;
  targetDate: string | null;
  repositories: string[];
  createdAt: number;
  updatedAt: number;
};

type ProjectPatch = Omit<WorkspaceProject, "id" | "createdAt" | "updatedAt">;
type OptionalFields<T> = { [Key in keyof T]?: T[Key] | undefined };

export type CreateProjectInput = Pick<WorkspaceProject, "id" | "name"> &
  OptionalFields<Omit<ProjectPatch, "name">>;
export type UpdateProjectInput = Pick<WorkspaceProject, "id"> & OptionalFields<ProjectPatch>;

export function createWorkspaceProject(
  input: CreateProjectInput,
  actorId: string,
  now: number,
): WorkspaceProject {
  return {
    id: input.id,
    name: input.name,
    summary: input.summary ?? "",
    icon: input.icon ?? null,
    status: input.status ?? "planned",
    leadAccountId: input.leadAccountId === undefined ? actorId : input.leadAccountId,
    targetDate: input.targetDate ?? null,
    repositories: input.repositories ?? [],
    createdAt: now,
    updatedAt: now,
  };
}

export function updateWorkspaceProject(
  project: WorkspaceProject,
  input: UpdateProjectInput,
  now: number,
): WorkspaceProject {
  return {
    ...project,
    name: input.name ?? project.name,
    summary: input.summary ?? project.summary,
    icon: input.icon === undefined ? project.icon : input.icon,
    status: input.status ?? project.status,
    leadAccountId: input.leadAccountId === undefined ? project.leadAccountId : input.leadAccountId,
    targetDate: input.targetDate === undefined ? project.targetDate : input.targetDate,
    repositories: input.repositories ?? project.repositories,
    updatedAt: now,
  };
}

const projectFields = {
  summary: projectSummarySchema,
  icon: projectIconSchema.nullable(),
  status: projectStatusSchema,
  leadAccountId: z.string().min(1).max(128).nullable(),
  targetDate: projectTargetDateSchema.nullable(),
  repositories: projectRepositoriesSchema,
};

export const workspaceProjectSchema: z.ZodType<WorkspaceProject> = z.strictObject({
  id: z.uuid(),
  name: projectNameSchema,
  ...projectFields,
  repositories: z
    .array(
      z
        .string()
        .min(1)
        .max(512)
        .refine((value) => normalizeProjectRepository(value) === value),
    )
    .max(20),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const createProjectInputSchema: z.ZodType<CreateProjectInput> = z.strictObject({
  id: z.uuid(),
  name: projectNameSchema,
  ...z.object(projectFields).partial().shape,
});

export const updateProjectInputSchema: z.ZodType<UpdateProjectInput> = z
  .strictObject({
    id: z.uuid(),
    ...z.object({ name: projectNameSchema, ...projectFields }).partial().shape,
  })
  .refine(({ id: _id, ...patch }) => Object.keys(patch).length > 0);

export const projectMutationResultSchema: z.ZodType<{ project: WorkspaceProject }> = z.strictObject(
  {
    project: workspaceProjectSchema,
  },
);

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
  const exact = projects.find((project) => project.id === normalized);
  return exact ? [exact] : projects.filter((project) => project.name.toLowerCase() === normalized);
}
