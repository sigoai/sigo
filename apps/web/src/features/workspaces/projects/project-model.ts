import {
  PROJECT_STATUS_LABELS,
  type ProjectStatus,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";

export const projectGroups = ["in_progress", "planned", "backlog", "paused", "closed"] as const;
export type ProjectGroup = (typeof projectGroups)[number];

export const projectGroupLabels: Readonly<Record<ProjectGroup, string>> = {
  ...PROJECT_STATUS_LABELS,
  closed: "Closed",
};

export function isClosedProject(status: ProjectStatus): status is "completed" | "canceled" {
  return status === "completed" || status === "canceled";
}

export function groupProjects(projects: readonly WorkspaceProject[]) {
  const groups = new Map<ProjectGroup, WorkspaceProject[]>();
  const sorted = [...projects].sort(
    (a, b) =>
      (a.targetDate ?? "9999-99-99").localeCompare(b.targetDate ?? "9999-99-99") ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
  for (const project of sorted) {
    const group = isClosedProject(project.status) ? "closed" : project.status;
    const existing = groups.get(group);
    if (existing) existing.push(project);
    else groups.set(group, [project]);
  }
  return groups;
}

export function isProjectOverdue(project: WorkspaceProject, today: Date): boolean {
  if (!project.targetDate || isClosedProject(project.status)) return false;
  const year = String(today.getFullYear()).padStart(4, "0");
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return project.targetDate < `${year}-${month}-${day}`;
}

export function repositorySuggestions(
  projects: readonly WorkspaceProject[],
  excludeId?: string,
): string[] {
  return [
    ...new Set(
      projects
        .filter((project) => project.id !== excludeId)
        .flatMap((project) => project.repositories),
    ),
  ].sort((a, b) => a.localeCompare(b));
}
