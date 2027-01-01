import type { WorkspaceProject } from "./project-contract.ts";

export const PROJECT_RESTORE_WINDOW_MS: number = 30 * 24 * 60 * 60 * 1000;

export function projectRestoreDeadline(deletedAt: number): number {
  return deletedAt + PROJECT_RESTORE_WINDOW_MS;
}

export function canManageProject({
  project,
  accountId,
  role,
}: {
  project: Pick<WorkspaceProject, "leadAccountId">;
  accountId: string | null;
  role: "owner" | "member" | "guest";
}): boolean {
  return (
    role === "owner" ||
    (role === "member" && accountId !== null && accountId === project.leadAccountId)
  );
}

export function canRestoreProject({
  project,
  accountId,
  role,
  now,
}: {
  project: Pick<WorkspaceProject, "deletedAt" | "leadAccountId">;
  accountId: string | null;
  role: "owner" | "member" | "guest";
  now: number;
}): boolean {
  return (
    project.deletedAt !== null &&
    now < projectRestoreDeadline(project.deletedAt) &&
    canManageProject({ project, accountId, role })
  );
}
