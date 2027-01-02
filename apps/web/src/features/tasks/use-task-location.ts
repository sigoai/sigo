import type { TaskRow } from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";

import { usePageLocation } from "../shell/use-page-location.ts";

export function useTaskLocation(
  workspace: Workspace,
  task: TaskRow,
  identifier: string,
  comment?: string,
  embedded?: boolean,
) {
  usePageLocation(
    embedded ? undefined : `${identifier} ${task.title} - ${workspace.name}`,
    embedded
      ? undefined
      : {
          kind: "workspace",
          workspaceId: workspace.id,
          page: { kind: "task", taskId: task.id, comment },
        },
  );
}
