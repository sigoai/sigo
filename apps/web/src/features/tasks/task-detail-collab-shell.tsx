import { getCollabRevision, listCollabRevisions, restoreCollabRevision } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId, type CollabRevisionSummary } from "@sigo/collab/schema";
import { resolveTaskStatus, type TaskRow } from "@sigo/tasks/contract";
import { useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  TaskCollabDescriptionEditor,
  type TaskDescriptionHistoryPreview,
} from "./task-collab-description-editor.tsx";
import { TaskDescriptionConversionNotices } from "./task-description-conversion-notices.tsx";
import {
  buildRevisionPreviewMeta,
  TaskDescriptionHistoryPanel,
} from "./task-description-history.tsx";
import { TaskDetailView, type TaskDetailViewProps } from "./task-detail-view.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Connects `TaskDetailView`'s `renderDescription` and `renderHistoryPanel` seams to
// `TaskCollabDescriptionEditor` and `TaskDescriptionHistoryPanel` (SIGO-655).
// Uses React Query (`useQuery` / `useMutation`) for revision list, detail, and restore so task-switch
// requests cancel automatically via `AbortSignal` without manual `try/finally` state machines.

export interface TaskDetailCollabShellProps extends Omit<
  TaskDetailViewProps,
  "renderDescription" | "renderHistoryPanel"
> {
  readonly task: TaskRow;
}

function revisionsListQueryKey(serviceOrigin: string, workspaceId: string, roomId: string) {
  return [
    "service",
    serviceOrigin,
    "workspaces",
    workspaceId,
    "collab-rooms",
    roomId,
    "revisions",
  ] as const;
}

function revisionDetailQueryKey(
  serviceOrigin: string,
  workspaceId: string,
  roomId: string,
  revisionId: string | null,
) {
  return [
    "service",
    serviceOrigin,
    "workspaces",
    workspaceId,
    "collab-rooms",
    roomId,
    "revisions",
    revisionId,
  ] as const;
}

export function TaskDetailCollabShell(props: TaskDetailCollabShellProps) {
  const { task, now: fixedNow } = props;
  const queryClient = useQueryClient();
  const {
    workspace,
    serviceOrigin,
    session,
    members,
    currentAccountId,
    canMutate,
    isOffline,
    getAuthToken,
    setCollabRoomActive,
    showInfoToast,
    descriptionConversion,
    toastNotice,
  } = useWorkspaceTasksSession();

  const statusesQuery = useWorkspaceTaskStatuses(session);
  const currentStatus = resolveTaskStatus(
    task.statusId,
    new Map(statusesQuery.items.map((status) => [status.id, status])),
  );
  const isClosedTask =
    currentStatus?.category === "completed" || currentStatus?.category === "canceled";

  const memberSelf = members.find((member) => member.you || member.accountId === currentAccountId);
  const currentUser = {
    accountId: currentAccountId,
    name: memberSelf?.name ?? "Member",
  };

  const roomId = formatTaskDescriptionRoomId(task.id);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [trackedTaskId, setTrackedTaskId] = useState(task.id);

  if (task.id !== trackedTaskId) {
    setTrackedTaskId(task.id);
    setHistoryOpen(false);
    setSelectedRevisionId(null);
  }

  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);

  const listQueryKey = revisionsListQueryKey(serviceOrigin, workspace.id, roomId);
  const revisionsQuery = useInfiniteQuery({
    queryKey: listQueryKey,
    initialPageParam: null as number | null,
    queryFn: ({ signal, pageParam }) =>
      listCollabRevisions({
        ...(pageParam !== null && { before: pageParam }),
        serviceOrigin,
        workspaceId: workspace.id,
        roomId,
        getToken: getAuthToken,
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor,
    enabled: historyOpen && Boolean(serviceOrigin),
    retry: false,
  });

  const detailQuery = useQuery({
    queryKey: revisionDetailQueryKey(serviceOrigin, workspace.id, roomId, selectedRevisionId),
    queryFn: ({ signal }) =>
      getCollabRevision({
        serviceOrigin,
        workspaceId: workspace.id,
        roomId,
        revisionId: selectedRevisionId!,
        getToken: getAuthToken,
        signal,
      }),
    enabled: historyOpen && Boolean(serviceOrigin) && selectedRevisionId !== null,
    retry: false,
  });

  const restoreMutation = useMutation({
    mutationFn: (input: { readonly revisionId: string; readonly onCloseHistory: () => void }) =>
      restoreCollabRevision({
        serviceOrigin,
        workspaceId: workspace.id,
        roomId,
        revisionId: input.revisionId,
        getToken: getAuthToken,
      }),
    onSuccess: (restored, variables) => {
      setSelectedRevisionId(null);
      setHistoryOpen(false);
      variables.onCloseHistory();
      void queryClient.invalidateQueries({ queryKey: listQueryKey });
      showInfoToast(
        restored.revision
          ? `Restored description as revision ${String(restored.revision.revisionNumber)}`
          : "Description is already up to date.",
      );
    },
    onError: (error: unknown) => {
      showInfoToast(
        error instanceof Error ? error.message : "Could not restore description revision.",
      );
    },
  });

  const revisions = revisionsQuery.data?.pages.flatMap((page) => page.revisions) ?? [];
  const revisionsError = revisionsQuery.isError
    ? revisionsQuery.error instanceof Error
      ? revisionsQuery.error.message
      : "Could not load description history."
    : detailQuery.isError
      ? detailQuery.error instanceof Error
        ? detailQuery.error.message
        : "Could not load that description revision."
      : null;
  const previewRevision = selectedRevisionId !== null ? (detailQuery.data ?? null) : null;

  const now = fixedNow ?? clockNow;
  const latestRevisionId = revisions[0]?.id ?? null;

  function handleHistoryOpenChange(nextOpen: boolean) {
    setHistoryOpen(nextOpen);
    if (nextOpen) {
      void queryClient.invalidateQueries({ queryKey: listQueryKey });
    } else {
      setSelectedRevisionId(null);
    }
  }

  function handleSelectRevision(revision: CollabRevisionSummary) {
    setSelectedRevisionId(revision.id);
  }

  function handleRestoreRevision(onCloseHistory: () => void) {
    if (!previewRevision || !canMutate || restoreMutation.isPending) return;
    restoreMutation.mutate({ revisionId: previewRevision.id, onCloseHistory });
  }

  return (
    <TaskDetailView
      {...props}
      onHistoryOpenChange={handleHistoryOpenChange}
      renderDescription={({
        task: slotTask,
        readOnly,
        historyOpen: slotHistoryOpen,
        onCloseHistory,
        onShowSubTasks,
      }) => {
        const activePreview: TaskDescriptionHistoryPreview | null =
          slotHistoryOpen && previewRevision
            ? {
                revision: previewRevision,
                ...buildRevisionPreviewMeta(previewRevision, members, currentAccountId),
                isCurrent: previewRevision.id === latestRevisionId,
                restoring: restoreMutation.isPending,
                onRestore: () => handleRestoreRevision(onCloseHistory),
              }
            : null;

        return (
          <>
            <TaskCollabDescriptionEditor
              workspaceId={workspace.id}
              serviceOrigin={serviceOrigin}
              task={slotTask}
              isClosedTask={isClosedTask}
              isOffline={isOffline}
              readOnly={readOnly}
              getToken={getAuthToken}
              currentUser={currentUser}
              historyPreview={activePreview}
              onActiveRoomChange={setCollabRoomActive}
              onConvertSelection={
                descriptionConversion
                  ? (selection) => descriptionConversion.start(slotTask.id, selection)
                  : undefined
              }
            />
            {descriptionConversion && (
              <TaskDescriptionConversionNotices
                taskId={slotTask.id}
                conversion={descriptionConversion}
                canMutate={canMutate}
                toastMessage={toastNotice?.message}
                onShowSubTasks={onShowSubTasks}
              />
            )}
          </>
        );
      }}
      renderHistoryPanel={({ task: slotTask, isNarrow, onClose }) => (
        <TaskDescriptionHistoryPanel
          taskId={slotTask.id}
          revisions={revisions}
          loading={revisionsQuery.isPending || revisionsQuery.isFetching}
          error={revisionsError}
          selectedRevisionId={selectedRevisionId}
          members={members}
          currentAccountId={currentAccountId}
          now={now}
          stacked={isNarrow}
          onSelectRevision={handleSelectRevision}
          onClose={onClose}
          onLoadMore={
            revisionsQuery.hasNextPage ? () => void revisionsQuery.fetchNextPage() : undefined
          }
          onRetry={() => {
            if (revisionsQuery.isError) void revisionsQuery.refetch();
            if (detailQuery.isError) void detailQuery.refetch();
          }}
        />
      )}
    />
  );
}
