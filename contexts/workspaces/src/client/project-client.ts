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
  createProjectInputSchema,
  createWorkspaceProject,
  projectLifecycleInputSchema,
  projectMutationResultSchema,
  updateProjectInputSchema,
  updateWorkspaceProject,
  type CreateProjectInput,
  type UpdateProjectInput,
  type WorkspaceProject,
} from "../project-contract.ts";
import { projectsCollectionDescriptor } from "./workspace-content-collections.ts";
import type { WorkspaceSyncSession } from "./workspace-sync-client.ts";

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
) {
  const mutationId = crypto.randomUUID();
  const confirmed = session
    .mutate({
      mutationId,
      type,
      payload,
      optimistic: [{ collection: PROJECTS_COLLECTION, op: "upsert", item: project }],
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
  return mutateProject(session, CREATE_PROJECT_MUTATION, payload, project);
}

export function updateProjectOptimistically(
  session: WorkspaceSyncSession,
  input: UpdateProjectInput,
): ProjectMutationHandle | undefined {
  const payload = updateProjectInputSchema.parse(input);
  const current = session.getCollection(projectsCollectionDescriptor).get(payload.id);
  if (!current || current.deletedAt !== null) return;
  const project = updateWorkspaceProject(current, payload, Date.now());
  return mutateProject(session, UPDATE_PROJECT_MUTATION, payload, project);
}

export function deleteProjectOptimistically(
  session: WorkspaceSyncSession,
  id: string,
  actor: { accountId: string | null; name: string | null },
): ProjectMutationHandle | undefined {
  const payload = projectLifecycleInputSchema.parse({ id });
  const current = session.getCollection(projectsCollectionDescriptor).get(id);
  if (!current || current.deletedAt !== null) return;
  const now = Date.now();
  return mutateProject(session, DELETE_PROJECT_MUTATION, payload, {
    ...current,
    deletedAt: now,
    deletedBy: actor.accountId,
    deletedByName: actor.name,
    updatedAt: now,
  });
}

export function restoreProjectOptimistically(
  session: WorkspaceSyncSession,
  id: string,
): ProjectMutationHandle | undefined {
  const payload = projectLifecycleInputSchema.parse({ id });
  const current = session.getCollection(projectsCollectionDescriptor).get(id);
  if (!current || current.deletedAt === null) return;
  return mutateProject(session, RESTORE_PROJECT_MUTATION, payload, {
    ...current,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
    updatedAt: Date.now(),
  });
}
