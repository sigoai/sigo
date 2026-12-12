import type { PaletteItem } from "@sigo/commands";

import type { TaskRow } from "./contract.ts";

// Task Palette items (ADR-0065): pure projection of a Workspace's local Task replica. Tasks match by identifier and
// title only, the same fields as remote Task search, so a word that appears only in a description never matches.

/** Primary Command of a Task Palette item: open the Task detail. */
export const OPEN_TASK_COMMAND = "open-task";

export interface TaskPaletteSnapshot {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly tasks: readonly TaskRow[];
  /** Display name of a Task's status, such as `In progress`. */
  readonly statusName: (statusId: string) => string | undefined;
}

/** One item per live Task; the title leads with the identifier (`SIGO-723 Project lifecycle`). */
export function taskPaletteItems(snapshot: TaskPaletteSnapshot): PaletteItem[] {
  const { workspaceId, workspaceName, statusName } = snapshot;
  return snapshot.tasks.flatMap((task) =>
    task.deletedAt === null
      ? [
          {
            ref: { kind: "task", workspaceId, taskId: task.id },
            title: task.identifier ? `${task.identifier} ${task.title}` : task.title,
            subtitle: [workspaceName, statusName(task.statusId)]
              .filter((part): part is string => Boolean(part))
              .join(" · "),
            searchTerms: [],
            primaryCommand: OPEN_TASK_COMMAND,
            enterable: false,
          } satisfies PaletteItem,
        ]
      : [],
  );
}
