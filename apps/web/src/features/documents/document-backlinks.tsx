import type { DocumentBacklinkItem } from "@sigo/documents/contract";
import { listDocumentBacklinks, useWorkspaceDocuments } from "@sigo/documents/headless";
import { queryKeys } from "@sigo/state/react";
import {
  resolveTaskStatus,
  taskStatusColorSchema,
  type TaskStatusCategory,
  type TaskStatusColor,
} from "@sigo/tasks/contract";
import { useWorkspaceTasks, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import {
  projectsCollectionDescriptor,
  useWorkspaceSyncCollection,
} from "@sigo/workspaces/headless";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import { TaskStatusGlyph } from "../tasks/task-glyphs.tsx";
import { useOptionalCollabMentionNavigation } from "./collab-mention-context.tsx";
import { DocumentIcon } from "./document-icons.tsx";
import { displayDocumentTitle } from "./document-tree-model.ts";

// Backlinks section rendered below the last block of an open Document via `DocumentEditor.afterBodySlot`
// matching DeskWorkspaceDocuments (`backlinks` state; Decision 0077, ADR-0069, SIGO-799).

const VALID_TASK_CATEGORIES = new Set<string>([
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

function asTaskCategory(raw: string | null | undefined): TaskStatusCategory {
  if (raw && VALID_TASK_CATEGORIES.has(raw)) {
    return raw as TaskStatusCategory;
  }
  return "unstarted";
}

function asTaskColor(raw: string | null | undefined): TaskStatusColor {
  const parsed = taskStatusColorSchema.safeParse(raw);
  return parsed.success ? parsed.data : "label-gray";
}

function kindLabel(sourceType: DocumentBacklinkItem["sourceType"]): string {
  switch (sourceType) {
    case "task":
      return "Task";
    case "project":
      return "Project";
    case "document":
      return "Document";
  }
}

export interface DocumentBacklinksProps {
  readonly documentId: string;
}

export function DocumentBacklinks({ documentId }: DocumentBacklinksProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  return <DocumentBacklinksLoaded ctx={ctx} documentId={documentId} />;
}

function DocumentBacklinksLoaded({
  ctx,
  documentId,
}: {
  readonly ctx: WorkspaceTasksContextValue;
  readonly documentId: string;
}) {
  const navigation = useOptionalCollabMentionNavigation();
  const docsQuery = useWorkspaceDocuments(ctx.session);
  const tasksQuery = useWorkspaceTasks(ctx.session);
  const statusesQuery = useWorkspaceTaskStatuses(ctx.session);
  const projectsQuery = useWorkspaceSyncCollection(ctx.session, projectsCollectionDescriptor);

  const query = useQuery({
    queryKey: queryKeys.service(
      ctx.serviceOrigin,
      "documents",
      "backlinks",
      ctx.workspace.id,
      documentId,
    ),
    queryFn: () => listDocumentBacklinks(ctx.session, documentId),
    enabled: !ctx.isOffline,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const { refetch } = query;
  const lastSeqRef = useRef(ctx.sessionSeq);
  useEffect(() => {
    if (lastSeqRef.current === ctx.sessionSeq) return;
    lastSeqRef.current = ctx.sessionSeq;
    if (!ctx.isOffline) {
      void refetch();
    }
  }, [ctx.isOffline, ctx.sessionSeq, refetch]);

  const rawItems = query.data ?? [];
  if (rawItems.length === 0) return null;

  const docById = new Map(docsQuery.items.map((doc) => [doc.id, doc]));
  const taskById = new Map(tasksQuery.items.map((task) => [task.id, task]));
  const statusById = new Map(statusesQuery.items.map((status) => [status.id, status]));
  const projectById = new Map(projectsQuery.items.map((project) => [project.id, project]));

  // Combine authoritative server rows with optimistic local replica visibility so soft-deleting
  // a mentioning Document, Task, or Project hides it with zero latency.
  const visibleItems = rawItems.filter((item) => {
    if (item.sourceType === "document") {
      if (!docsQuery.isReady) return true;
      const doc = docById.get(item.sourceId);
      return doc !== undefined && doc.deletedAt === null;
    }
    if (item.sourceType === "task") {
      if (!tasksQuery.isReady) return true;
      return taskById.has(item.sourceId);
    }
    if (!projectsQuery.isReady) return true;
    const project = projectById.get(item.sourceId);
    return project !== undefined && project.deletedAt === null;
  });

  if (visibleItems.length === 0) return null;

  return (
    <section
      aria-label="Backlinks"
      data-slot="document-backlinks"
      className="mt-7 flex flex-col gap-1 border-t border-line-hair pt-4"
    >
      <h2 className="m-0 mb-1.5 flex items-center gap-1.5 text-body font-semibold text-fg-subtle">
        <span>Backlinks</span>
        <span data-slot="document-backlinks-count" className="font-medium">
          {visibleItems.length}
        </span>
      </h2>
      <div className="flex flex-col gap-1">
        {visibleItems.map((item) => {
          const liveDoc = item.sourceType === "document" ? docById.get(item.sourceId) : undefined;
          const liveTask = item.sourceType === "task" ? taskById.get(item.sourceId) : undefined;
          const liveStatus = liveTask
            ? resolveTaskStatus(liveTask.statusId, statusById)
            : undefined;
          const liveProject =
            item.sourceType === "project" ? projectById.get(item.sourceId) : undefined;

          const displayTitle =
            item.sourceType === "task"
              ? liveTask
                ? liveTask.identifier
                  ? `${liveTask.identifier} ${liveTask.title}`
                  : liveTask.title
                : item.taskKey
                  ? `${item.taskKey} ${item.title}`
                  : item.title
              : item.sourceType === "project"
                ? (liveProject?.name ?? item.title)
                : displayDocumentTitle(liveDoc?.title ?? item.title);

          function handleOpen() {
            if (!navigation) return;
            if (item.sourceType === "task") {
              const key = liveTask?.identifier ?? item.taskKey;
              if (key) navigation.openTask(key);
              return;
            }
            if (item.sourceType === "project") {
              const target =
                liveProject ??
                (item.shortId ? { shortId: item.shortId, name: item.title } : undefined);
              if (target) navigation.openProject(target);
              return;
            }
            const target =
              liveDoc ?? (item.shortId ? { shortId: item.shortId, title: item.title } : undefined);
            if (target) navigation.openDocument(target);
          }

          return (
            <button
              key={`${item.sourceType}:${item.sourceId}`}
              type="button"
              data-slot="document-backlink-item"
              data-source-type={item.sourceType}
              data-source-id={item.sourceId}
              onClick={handleOpen}
              className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-inner border-0 bg-transparent px-2 py-1 text-left text-body text-fg outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              {item.sourceType === "task" ? (
                <TaskStatusGlyph
                  status={
                    liveStatus ?? {
                      category: asTaskCategory(item.statusCategory),
                      color: asTaskColor(item.statusColor),
                    }
                  }
                  statuses={statusesQuery.items}
                  className="size-4"
                />
              ) : item.sourceType === "project" ? (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="flex-none text-fg-muted"
                >
                  <path d="M2.5 3.5h4l1.5 1.5h5.5v7.5h-11z" />
                </svg>
              ) : (
                <DocumentIcon
                  icon={liveDoc?.icon ?? item.icon}
                  className="size-4 flex-none text-fg-muted"
                  strokeWidth={1.4}
                />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-fg">{displayTitle}</span>
                {item.excerpt.length > 0 && (
                  <span className="truncate text-label text-fg-subtle">{item.excerpt}</span>
                )}
              </span>
              <span className="flex-none text-label text-fg-subtle">
                {kindLabel(item.sourceType)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
