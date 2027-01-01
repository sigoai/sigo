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
  type UpdateProjectInput,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  canManageProject,
  canRestoreProject,
  isProjectManagement,
  isRestrictedProjectCreation,
} from "../project-permissions.ts";
import { projectsCollectionDescriptor } from "./workspace-content-collections.ts";
import type {
  WorkspaceOptimisticOp,
  WorkspacePatchCondition,
  WorkspaceSyncSession,
} from "./workspace-sync-client.ts";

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
  optimistic: readonly WorkspaceOptimisticOp[],
) {
  const mutationId = crypto.randomUUID();
  const confirmed = session
    .mutate({
      mutationId,
      type,
      payload,
      optimistic,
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
  if (
    session.getRole() === "guest" ||
    (payload.via !== undefined && isRestrictedProjectCreation(payload))
  ) {
    return mutateProject(session, CREATE_PROJECT_MUTATION, payload, project, []);
  }
  return mutateProject(session, CREATE_PROJECT_MUTATION, payload, project, [
    {
      collection: PROJECTS_COLLECTION,
      op: "upsert",
      item: project,
    },
  ]);
}

const ACTIVE_PROJECT_CONDITION: WorkspacePatchCondition = {
  field: "deletedAt",
  op: "eq",
  value: null,
};
const DELETED_PROJECT_CONDITION: WorkspacePatchCondition = {
  field: "deletedAt",
  op: "neq",
  value: null,
};

function projectPatchOp(
  id: string,
  patch: Record<string, unknown>,
  when: readonly WorkspacePatchCondition[],
): WorkspaceOptimisticOp {
  return { collection: PROJECTS_COLLECTION, op: "patch", id, patch, when };
}

function projectUpdatePatchOps(payload: UpdateProjectInput, now: number): WorkspaceOptimisticOp[] {
  const { id, via: _via, ...rawFields } = payload;
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawFields)) {
    if (value !== undefined) fields[key] = value;
  }
  const ops: WorkspaceOptimisticOp[] = [];
  if (payload.status === "in_progress") {
    ops.push(
      projectPatchOp(id, { startedAt: now }, [
        ACTIVE_PROJECT_CONDITION,
        { field: "status", op: "neq", value: "in_progress" },
        { field: "startedAt", op: "eq", value: null },
      ]),
    );
    ops.push(projectPatchOp(id, { ...fields, closedAt: null }, [ACTIVE_PROJECT_CONDITION]));
  } else if (payload.status === "completed" || payload.status === "canceled") {
    ops.push(
      projectPatchOp(id, { closedAt: now }, [
        ACTIVE_PROJECT_CONDITION,
        { field: "status", op: "neq", value: payload.status },
        { field: "closedAt", op: "eq", value: null },
      ]),
    );
    ops.push(projectPatchOp(id, fields, [ACTIVE_PROJECT_CONDITION]));
  } else if (payload.status !== undefined) {
    ops.push(projectPatchOp(id, { ...fields, closedAt: null }, [ACTIVE_PROJECT_CONDITION]));
  } else {
    ops.push(projectPatchOp(id, fields, [ACTIVE_PROJECT_CONDITION]));
  }
  ops.push(
    projectPatchOp(id, { updatedAt: now }, [
      ACTIVE_PROJECT_CONDITION,
      { field: "updatedAt", op: "lt", value: now },
    ]),
  );
  return ops;
}

export function updateProjectOptimistically(
  session: WorkspaceSyncSession,
  input: UpdateProjectInput,
): ProjectMutationHandle | undefined {
  const payload = updateProjectInputSchema.parse(input);
  const current = session.getCollection(projectsCollectionDescriptor).get(payload.id);
  if (!current || current.deletedAt !== null) return;
  const role = session.getRole();
  if (
    role === "guest" ||
    (isProjectManagement(payload) &&
      (payload.via !== undefined ||
        !canManageProject({ project: current, accountId: session.accountId ?? null, role })))
  ) {
    return mutateProject(session, UPDATE_PROJECT_MUTATION, payload, current, []);
  }
  const now = Date.now();
  return mutateProject(
    session,
    UPDATE_PROJECT_MUTATION,
    payload,
    applyProjectOverlay(current, { kind: "update", id: payload.id, input: payload, now }),
    projectUpdatePatchOps(payload, now),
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
  if (
    !canManageProject({
      project: current,
      accountId: session.accountId ?? actor.accountId,
      role: session.getRole(),
    })
  ) {
    return mutateProject(session, DELETE_PROJECT_MUTATION, payload, current, []);
  }
  const now = Date.now();
  return mutateProject(
    session,
    DELETE_PROJECT_MUTATION,
    payload,
    applyProjectOverlay(current, {
      kind: "delete",
      id,
      now,
      actorId: actor.accountId,
      actorName: actor.name,
    }),
    [
      projectPatchOp(id, { updatedAt: now }, [
        ACTIVE_PROJECT_CONDITION,
        { field: "updatedAt", op: "lt", value: now },
      ]),
      projectPatchOp(
        id,
        { deletedAt: now, deletedBy: actor.accountId, deletedByName: actor.name },
        [ACTIVE_PROJECT_CONDITION],
      ),
    ],
  );
}

export function restoreProjectOptimistically(
  session: WorkspaceSyncSession,
  id: string,
): ProjectMutationHandle | undefined {
  const payload = projectLifecycleInputSchema.parse({ id });
  const current = session.getCollection(projectsCollectionDescriptor).get(id);
  if (!current || current.deletedAt === null) return;
  const now = Date.now();
  if (
    !canRestoreProject({
      project: current,
      accountId: session.accountId ?? null,
      role: session.getRole(),
      now,
    })
  ) {
    return mutateProject(session, RESTORE_PROJECT_MUTATION, payload, current, []);
  }
  return mutateProject(
    session,
    RESTORE_PROJECT_MUTATION,
    payload,
    applyProjectOverlay(current, { kind: "restore", id, now }),
    [
      projectPatchOp(id, { updatedAt: now }, [
        DELETED_PROJECT_CONDITION,
        { field: "updatedAt", op: "lt", value: now },
      ]),
      projectPatchOp(id, { deletedAt: null, deletedBy: null, deletedByName: null }, [
        DELETED_PROJECT_CONDITION,
      ]),
    ],
  );
}

export function optimisticProjectAutoStart(
  session: WorkspaceSyncSession,
  projectId: string | null,
  now: number,
): WorkspaceOptimisticOp[] {
  if (projectId === null) return [];
  const project = session.getCollection(projectsCollectionDescriptor).get(projectId);
  if (!project || project.deletedAt !== null) return [];
  const autoStartWhen: readonly WorkspacePatchCondition[] = [
    ACTIVE_PROJECT_CONDITION,
    { field: "status", op: "eq", value: "planned" },
  ];
  return [
    projectPatchOp(projectId, { startedAt: now }, [
      ...autoStartWhen,
      { field: "startedAt", op: "eq", value: null },
    ]),
    projectPatchOp(projectId, { updatedAt: now }, [
      ...autoStartWhen,
      { field: "updatedAt", op: "lt", value: now },
    ]),
    projectPatchOp(projectId, { status: "in_progress", closedAt: null }, autoStartWhen),
  ];
}
