import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  searchTasks,
  type TaskRow,
  type TaskSearchHit,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { cn, CommandGroup, CommandItem, CommandShortcut } from "../../ui/index.ts";
import { useActiveWorkspaceTasksBridge } from "./active-workspace-tasks-bridge.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";

// Workspace-scoped `Cmd+K` Task search matching DeskTaskSearch (`results`, `noMatch`; Decision 0124, SIGO-654).
// Reads directly from the active Workspace's local replica synchronously (works 100% offline).

const EMPTY_TASKS: readonly TaskRow[] = [];
const TILE_DOT_CLASS: Readonly<Record<string, string>> = {
  "tile-1": "bg-fg-on-tile-1",
  "tile-2": "bg-fg-on-tile-2",
  "tile-3": "bg-fg-on-tile-3",
  "tile-4": "bg-fg-on-tile-4",
};

function readSessionTasks(target: WorkspaceSyncSession | null): readonly TaskRow[] {
  return target ? target.getCollection(tasksCollectionDescriptor).list() : EMPTY_TASKS;
}

function readSessionStatuses(target: WorkspaceSyncSession | null): readonly TaskStatusRow[] {
  const list = target
    ? target.getCollection(taskStatusesCollectionDescriptor).list()
    : DEFAULT_TASK_STATUSES;
  return list.length > 0 ? list : DEFAULT_TASK_STATUSES;
}

function useOptionalSessionTasks(session: WorkspaceSyncSession | null): readonly TaskRow[] {
  const [snapshot, setSnapshot] = useState<{
    readonly session: WorkspaceSyncSession | null;
    readonly items: readonly TaskRow[];
  }>(() => ({
    session,
    items: readSessionTasks(session),
  }));

  if (snapshot.session !== session) {
    setSnapshot({
      session,
      items: readSessionTasks(session),
    });
  }

  useEffect(() => {
    if (!session) return;
    const collection = session.getCollection(tasksCollectionDescriptor);
    return collection.subscribe(() => {
      setSnapshot({ session, items: collection.list() });
    });
  }, [session]);

  return snapshot.session === session ? snapshot.items : readSessionTasks(session);
}

function useOptionalSessionStatuses(
  session: WorkspaceSyncSession | null,
): readonly TaskStatusRow[] {
  const [snapshot, setSnapshot] = useState<{
    readonly session: WorkspaceSyncSession | null;
    readonly items: readonly TaskStatusRow[];
  }>(() => ({
    session,
    items: readSessionStatuses(session),
  }));

  if (snapshot.session !== session) {
    setSnapshot({
      session,
      items: readSessionStatuses(session),
    });
  }

  useEffect(() => {
    if (!session) return;
    const collection = session.getCollection(taskStatusesCollectionDescriptor);
    return collection.subscribe(() => {
      const list = collection.list();
      setSnapshot({ session, items: list.length > 0 ? list : DEFAULT_TASK_STATUSES });
    });
  }, [session]);

  return snapshot.session === session ? snapshot.items : readSessionStatuses(session);
}

export interface HighlightSegment {
  readonly text: string;
  readonly hit: boolean;
}

/** Splits `text` into plain and matched spans for every whitespace-separated token in `query`. */
export function highlightQueryTokens(text: string, query: string): readonly HighlightSegment[] {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return [{ text, hit: false }];
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return [{ text, hit: false }];

  const ranges: { readonly start: number; readonly end: number }[] = [];
  for (const token of tokens) {
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(token, from);
      if (idx < 0) break;
      ranges.push({ start: idx, end: idx + token.length });
      from = idx + token.length;
    }
  }
  if (ranges.length === 0) return [{ text, hit: false }];

  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const range of merged) {
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start), hit: false });
    }
    segments.push({ text: text.slice(range.start, range.end), hit: true });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), hit: false });
  }
  return segments;
}

export function HighlightedTokens({
  text,
  query,
}: {
  readonly text: string;
  readonly query: string;
}) {
  const segments = highlightQueryTokens(text, query);
  return (
    <>
      {segments.map((segment, index) =>
        segment.hit ? (
          <mark
            key={`hit-${String(index)}`}
            data-slot="palette-hit"
            className="bg-transparent font-semibold text-accent"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={`txt-${String(index)}`}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export interface ActiveTaskSearchPalette {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceKey: string;
  readonly workspaceColor: string;
  readonly canMutate: boolean;
  readonly openNewTask: (initialTitle?: string) => void;
  readonly statusesById: ReadonlyMap<string, TaskStatusRow>;
  readonly hits: readonly TaskSearchHit[];
  readonly recentTasks: readonly TaskRow[];
}

function pickRecentTasks(tasks: readonly TaskRow[], limit: number): TaskRow[] {
  const top: TaskRow[] = [];
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (!task || task.deletedAt !== null) continue;
    if (top.length < limit) {
      top.push(task);
      let j = top.length - 1;
      while (j > 0 && top[j - 1]!.updatedAt < top[j]!.updatedAt) {
        const tmp = top[j - 1]!;
        top[j - 1] = top[j]!;
        top[j] = tmp;
        j -= 1;
      }
    } else if (limit > 0 && task.updatedAt > top[limit - 1]!.updatedAt) {
      top[limit - 1] = task;
      let j = limit - 1;
      while (j > 0 && top[j - 1]!.updatedAt < top[j]!.updatedAt) {
        const tmp = top[j - 1]!;
        top[j - 1] = top[j]!;
        top[j] = tmp;
        j -= 1;
      }
    }
  }
  return top;
}

/** Returns active Workspace Task search state when a Workspace is open, or `null` otherwise. */
export function useTaskSearchPalette(query: string): ActiveTaskSearchPalette | null {
  const bridge = useActiveWorkspaceTasksBridge();
  const tasks = useOptionalSessionTasks(bridge?.session ?? null);
  const statuses = useOptionalSessionStatuses(bridge?.session ?? null);

  if (!bridge) return null;

  const statusesById = new Map<string, TaskStatusRow>();
  for (const status of statuses) {
    statusesById.set(status.id, status);
  }

  const trimmed = query.trim();
  const hits = trimmed.length > 0 ? searchTasks(tasks, trimmed, { limit: 20 }) : [];
  const recentTasks = trimmed.length === 0 ? pickRecentTasks(tasks, 6) : [];

  return {
    workspaceId: bridge.workspace.id,
    workspaceName: bridge.workspace.name,
    workspaceKey: bridge.session.getWorkspaceKey() || bridge.workspace.key,
    workspaceColor: bridge.workspace.color,
    canMutate: bridge.canMutate,
    openNewTask: bridge.openNewTask,
    statusesById,
    hits,
    recentTasks,
  };
}

export function WorkspacePaletteScopeBadge({
  name,
  color,
}: {
  readonly name: string;
  readonly color: string;
}) {
  const dotClass = TILE_DOT_CLASS[color] ?? "bg-fg-on-tile-1";
  return (
    <span
      data-slot="palette-scope"
      className="flex h-6 flex-none items-center gap-1.5 rounded-capsule bg-fill-regular px-2.5 text-label whitespace-nowrap text-fg-muted"
    >
      <span aria-hidden="true" className={cn("size-2.5 flex-none rounded-tile", dotClass)} />
      <span>{name}</span>
    </span>
  );
}

export function TaskCommandSearchSections({
  palette,
  query,
  onSelectTask,
  onCreateTask,
  showNoTaskMatch = true,
}: {
  readonly showNoTaskMatch?: boolean;
  readonly palette: ActiveTaskSearchPalette;
  readonly query: string;
  readonly onSelectTask: (workspaceId: string, taskKey: string) => void;
  readonly onCreateTask: (title: string) => void;
}) {
  const trimmed = query.trim();
  const hasQuery = trimmed.length > 0;
  const rows: readonly { readonly task: TaskRow; readonly snippet: string | null }[] = hasQuery
    ? palette.hits.map((hit) => ({
        task: hit.task,
        snippet: hit.match.field === "description" ? hit.match.snippet : null,
      }))
    : palette.recentTasks.map((task) => ({ task, snippet: null }));

  const noTaskMatch = hasQuery && rows.length === 0;

  return (
    <>
      {rows.length > 0 && (
        <CommandGroup heading="Tasks">
          {rows.map(({ task, snippet }) => {
            const status = palette.statusesById.get(task.statusId);
            const statusLabel = status?.name ?? "Planned";
            const keyLabel = task.identifier ?? `${palette.workspaceKey}-\u2026`;
            const targetKey = task.identifier ?? task.id;
            return (
              <CommandItem
                key={`task:${task.id}`}
                value={`task:${task.id}`}
                aria-label={`${keyLabel} ${task.title}, ${statusLabel}`}
                onSelect={() => onSelectTask(palette.workspaceId, targetKey)}
                className="min-h-10 items-start gap-3 px-3 py-2"
              >
                <TaskStatusGlyph status={status} className="mt-0.75" />
                <span className="mt-0.25 w-13 flex-none text-label leading-4.5 text-fg-subtle tabular-nums">
                  <HighlightedTokens text={keyLabel} query={trimmed} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate leading-5 font-medium text-fg">
                    <HighlightedTokens text={task.title} query={trimmed} />
                  </span>
                  {snippet && (
                    <span className="truncate text-label leading-4 text-fg-subtle">
                      <HighlightedTokens text={snippet} query={trimmed} />
                    </span>
                  )}
                </span>
                <span className="mt-0.25 flex-none text-label leading-4.5 text-fg-subtle">
                  {statusLabel}
                </span>
              </CommandItem>
            );
          })}
        </CommandGroup>
      )}

      {noTaskMatch && showNoTaskMatch && (
        <div
          data-slot="task-search-no-match"
          className="px-3 pt-4.5 pb-3.5 text-body leading-5 text-fg-muted"
        >
          No Tasks match {"\u201C"}
          {trimmed}
          {"\u201D"} in {palette.workspaceName}.
        </div>
      )}

      {hasQuery && palette.canMutate && (
        <CommandGroup heading={noTaskMatch ? undefined : "Commands"}>
          <CommandItem
            value={`new-task:${trimmed}`}
            onSelect={() => onCreateTask(trimmed)}
            className="min-h-10 gap-3 px-3 py-0"
          >
            <span
              aria-hidden="true"
              className="grid size-5.5 flex-none place-items-center rounded-tile bg-fill-regular text-fg-muted"
            >
              <Plus className="size-3" strokeWidth={2} />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-fg">
              New Task {"\u201C"}
              {trimmed}
              {"\u201D"}
            </span>
            <CommandShortcut className="ml-0">{noTaskMatch ? "\u21B5" : "C"}</CommandShortcut>
          </CommandItem>
        </CommandGroup>
      )}
    </>
  );
}
