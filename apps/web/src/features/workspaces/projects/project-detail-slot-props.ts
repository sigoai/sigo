import type { WorkspaceProject } from "@sigo/workspaces/contract";

import type { WorkspaceTasksContextValue } from "../../tasks/workspace-tasks-sync-context.tsx";
import type { ProjectPatch, emptyProjectMetrics } from "./workspace-projects.ts";

export interface ProjectDetailSlotProps {
  readonly project: WorkspaceProject;
  readonly workspaceContext: WorkspaceTasksContextValue;
  readonly metrics: typeof emptyProjectMetrics;
  readonly updateProject: (patch: ProjectPatch) => boolean;
}
