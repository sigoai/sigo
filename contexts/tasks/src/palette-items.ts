import type { PaletteItem } from "@sigo/commands";

import type { TaskRow } from "./contract.ts";
import type { TaskSearchHit } from "./task-search.ts";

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

/** Text a Task row shows and matches on: the identifier, then the title (`SIGO-723 Project lifecycle`). */
export function taskPaletteTitle(identifier: string | null, title: string): string {
  return identifier ? `${identifier} ${title}` : title;
}

/** One item per live Task; the title leads with the identifier (`SIGO-723 Project lifecycle`). */
export function taskPaletteItems(snapshot: TaskPaletteSnapshot): PaletteItem[] {
  const { workspaceId, workspaceName, statusName } = snapshot;
  const liveTasks = snapshot.tasks.filter((task) => task.deletedAt === null);
  const byId = new Map(liveTasks.map((task) => [task.id, task]));
  const items: PaletteItem[] = [];
  for (const task of liveTasks) {
    const parent = task.parentTaskId === null ? undefined : byId.get(task.parentTaskId);
    items.push({
      ref: { kind: "task", workspaceId, taskId: task.id },
      title: taskPaletteTitle(task.identifier, task.title),
      subtitle: [workspaceName, statusName(task.statusId)]
        .filter((part): part is string => Boolean(part))
        .join(" · "),
      ...(parent && {
        accessories: { parent: { title: parent.title, identifier: parent.identifier } },
      }),
      searchTerms: [],
      primaryCommand: OPEN_TASK_COMMAND,
      enterable: false,
    });
  }
  return items;
}

/**
 * Items for account-wide Task search hits (SIGO-742): same ref, title, and Command as local Task items, so an item
 * found both ways merges into one row. Search returns no status, so the subtitle is the Workspace name when known.
 */
export function taskSearchPaletteItems(
  hits: readonly TaskSearchHit[],
  workspaceName: (workspaceId: string) => string | undefined,
): PaletteItem[] {
  return hits.map((hit) => {
    const subtitle = workspaceName(hit.workspaceId);
    return {
      ref: { kind: "task", workspaceId: hit.workspaceId, taskId: hit.taskId },
      title: taskPaletteTitle(hit.identifier, hit.title),
      ...(subtitle && { subtitle }),
      ...(hit.parent && { accessories: { parent: hit.parent } }),
      searchTerms: [],
      primaryCommand: OPEN_TASK_COMMAND,
      enterable: false,
    } satisfies PaletteItem;
  });
}
