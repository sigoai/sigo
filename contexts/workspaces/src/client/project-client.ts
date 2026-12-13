import {
  PROJECTS_RESOLVE_PATH,
  resolvedProjectLinkSchema,
  workspaceKeySchema,
  type ResolvedProjectLink,
} from "../contract.ts";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
  applyProjectOverlay,
  createProjectInputSchema,
  createWorkspaceProject,
  projectLifecycleInputSchema,
  projectMutationResultSchema,
  updateProjectInputSchema,
  type CreateProjectInput,
  type ProjectOverlay,
  type UpdateProjectInput,
  type WorkspaceProject,
} from "../project-contract.ts";
import { projectsCollectionDescriptor } from "./workspace-content-collections.ts";
import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "./workspace-sync-client.ts";

export async function resolveProjectByWorkspaceKey({
  serviceOrigin,
  getToken,
  workspaceKey,
  reference,
  signal,
}: {
  serviceOrigin: string;
  getToken: () => Promise<string>;
  workspaceKey: string;
  reference: string;
  signal: AbortSignal;
}): Promise<ResolvedProjectLink | null> {
  const key = workspaceKeySchema.safeParse(workspaceKey.toUpperCase());
  if (!key.success) return null;
  const url = new URL(PROJECTS_RESOLVE_PATH, serviceOrigin);
  url.search = new URLSearchParams({ key: key.data, project: reference }).toString();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${await getToken()}` },
    redirect: "error",
    signal,
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Could not load this Project.");
  return resolvedProjectLinkSchema.parse(await response.json());
}

interface ProjectMutationHandle {
  readonly project: WorkspaceProject;
  readonly mutationId: string;
  readonly confirmed: Promise<WorkspaceProject>;
}

function mutateProject(
  session: WorkspaceSyncSession,
  type:
    | typeof CREATE_PROJECT_MUTATION
    | typeof UPDATE_PROJECT_MUTATION
    | typeof DELETE_PROJECT_MUTATION
    | typeof RESTORE_PROJECT_MUTATION,
  payload: { id: string },
  project: WorkspaceProject,
  optimistic: WorkspaceOptimisticOp,
) {
  const mutationId = crypto.randomUUID();
  const confirmed = session
    .mutate({
      mutationId,
      type,
      payload,
      optimistic: [optimistic],
    })
    .then(({ result }) => projectMutationResultSchema.parse(result).project);
  return { project, mutationId, confirmed };
}

export function createProjectOptimistically(
  session: WorkspaceSyncSession,
  input: CreateProjectInput,
  accountId: string | null,
): ProjectMutationHandle {
  const payload = createProjectInputSchema.parse(input);
  const project = createWorkspaceProject(payload, accountId, Date.now());
  return mutateProject(session, CREATE_PROJECT_MUTATION, payload, project, {
    collection: PROJECTS_COLLECTION,
    op: "upsert",
    item: project,
  });
}

export function updateProjectOptimistically(
  session: WorkspaceSyncSession,
  input: UpdateProjectInput,
): ProjectMutationHandle | undefined {
  const payload = updateProjectInputSchema.parse(input);
  const current = session.getCollection(projectsCollectionDescriptor).get(payload.id);
  if (!current || current.deletedAt !== null) return;
  const overlay = { kind: "update", id: payload.id, input: payload, now: Date.now() } as const;
  return mutateProject(
    session,
    UPDATE_PROJECT_MUTATION,
    payload,
    applyProjectOverlay(current, overlay),
    projectOverlayOp(overlay),
  );
}

export function deleteProjectOptimistically(
  session: WorkspaceSyncSession,
  id: string,
  actor: { accountId: string | null; name: string | null },
): ProjectMutationHandle | undefined {
  const payload = projectLifecycleInputSchema.parse({ id });
  const current = session.getCollection(projectsCollectionDescriptor).get(id);
  if (!current || current.deletedAt !== null) return;
  const overlay = {
    kind: "delete",
    id,
    now: Date.now(),
    actorId: actor.accountId,
    actorName: actor.name,
  } as const;
  return mutateProject(
    session,
    DELETE_PROJECT_MUTATION,
    payload,
    applyProjectOverlay(current, overlay),
    projectOverlayOp(overlay),
  );
}

export function restoreProjectOptimistically(
  session: WorkspaceSyncSession,
  id: string,
): ProjectMutationHandle | undefined {
  const payload = projectLifecycleInputSchema.parse({ id });
  const current = session.getCollection(projectsCollectionDescriptor).get(id);
  if (!current || current.deletedAt === null) return;
  const overlay = { kind: "restore", id, now: Date.now() } as const;
  return mutateProject(
    session,
    RESTORE_PROJECT_MUTATION,
    payload,
    applyProjectOverlay(current, overlay),
    projectOverlayOp(overlay),
  );
}

function projectOverlayOp(overlay: ProjectOverlay): WorkspaceOptimisticOp {
  return { collection: PROJECTS_COLLECTION, op: "project_overlay", overlay };
}

export function optimisticProjectAutoStart(
  session: WorkspaceSyncSession,
  projectId: string | null,
  now: number,
): WorkspaceOptimisticOp[] {
  if (projectId === null) return [];
  const project = session.getCollection(projectsCollectionDescriptor).get(projectId);
  if (!project || project.deletedAt !== null) return [];
  return [projectOverlayOp({ kind: "auto_start", id: projectId, now })];
}
