import type { PaletteItem } from "@sigo/commands";

import type { TaskRow } from "./contract.ts";
import type { TaskLabelRow } from "./contract/task-labels.ts";
import type { TaskViewRow } from "./contract/task-views.ts";
import type { TaskLabelIndex } from "./domain/task-label-filter.ts";
import { resolveTaskLabels } from "./domain/task-labels.ts";
import { BUILT_IN_TASK_VIEWS } from "./domain/task-view.ts";
import type { TaskSearchHit } from "./task-search.ts";

// Task Palette items (ADR-0065): pure projection of a Workspace's local Task replica. Tasks match by the words of
// their identifier, title and labels, like remote Task search (Design Decision 0279), so a word that appears only
// in a description never matches.

/** Primary Command of a Task Palette item: open the Task detail. */
export const OPEN_TASK_COMMAND = "open-task";

/** Primary Command of a View Palette item: open the Task list on it. */
export const OPEN_TASK_VIEW_COMMAND = "open-task-view";

export interface TaskPaletteSnapshot {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly tasks: readonly TaskRow[];
  /** Display name of a Task's status, such as `In progress`. */
  readonly statusName: (statusId: string) => string | undefined;
  readonly labels: TaskLabelIndex<TaskLabelRow>;
}

/** Text a Task row shows and matches on: the identifier, then the title (`SIGO-723 Project lifecycle`). */
export function taskPaletteTitle(identifier: string | null, title: string): string {
  return identifier ? `${identifier} ${title}` : title;
}

/** One item per live Task; the title leads with the identifier (`SIGO-723 Project lifecycle`). */
export function taskPaletteItems(snapshot: TaskPaletteSnapshot): PaletteItem[] {
  const { workspaceId, workspaceName, statusName, labels } = snapshot;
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
      wordMatch: { labels: resolveTaskLabels(task.labelIds ?? [], labels) },
      primaryCommand: OPEN_TASK_COMMAND,
      enterable: false,
    });
  }
  return items;
}

/** The Views of one Workspace: the built-in ones, without `My tasks` for a Guest, then the saved ones. */
export function taskViewPaletteItems(snapshot: {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly views: readonly TaskViewRow[];
  readonly canOwnTasks: boolean;
}): PaletteItem[] {
  const { workspaceId, workspaceName, views, canOwnTasks } = snapshot;
  return [...BUILT_IN_TASK_VIEWS.filter(({ id }) => id !== "mine" || canOwnTasks), ...views].map(
    ({ id, name }) => ({
      ref: { kind: "task-view", workspaceId, viewId: id },
      title: name,
      subtitle: workspaceName,
      searchTerms: ["view"],
      primaryCommand: OPEN_TASK_VIEW_COMMAND,
      enterable: false,
    }),
  );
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
      wordMatch: { labels: hit.labels ?? [] },
      primaryCommand: OPEN_TASK_COMMAND,
      enterable: false,
    } satisfies PaletteItem;
  });
}
