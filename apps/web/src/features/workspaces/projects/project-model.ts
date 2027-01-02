import type { ProjectProgress, ProjectStatus, WorkspaceProject } from "@sigo/workspaces/contract";

export const projectGroups = ["in_progress", "planned", "paused", "completed", "canceled"] as const;

export function projectProgressLabel({ completed, total }: ProjectProgress) {
  return total ? `${String(completed)} of ${String(total)} outcomes met` : "No outcomes yet";
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export function projectGoalSentences(summary: string) {
  return sentences.segment(summary);
}

export function isClosedProject(status: ProjectStatus): status is "completed" | "canceled" {
  return status === "completed" || status === "canceled";
}

export function groupProjects(projects: readonly WorkspaceProject[]) {
  const groups = new Map<ProjectStatus, WorkspaceProject[]>();
  const sorted = [...projects].sort(
    (a, b) =>
      (a.targetDate ?? "9999-99-99").localeCompare(b.targetDate ?? "9999-99-99") ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
  for (const project of sorted) {
    const existing = groups.get(project.status);
    if (existing) existing.push(project);
    else groups.set(project.status, [project]);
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
