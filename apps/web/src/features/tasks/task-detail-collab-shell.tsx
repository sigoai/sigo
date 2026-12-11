import { getCollabRevision, listCollabRevisions, restoreCollabRevision } from "@sigo/collab/client";
import {
  formatTaskDescriptionRoomId,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "@sigo/collab/schema";
import type { TaskRow } from "@sigo/tasks/contract";
import { useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import { useEffect, useEffectEvent, useState } from "react";

import {
  TaskCollabDescriptionEditor,
  type TaskDescriptionHistoryPreview,
} from "./task-collab-description-editor.tsx";
import {
  buildRevisionPreviewMeta,
  TaskDescriptionHistoryPanel,
} from "./task-description-history.tsx";
import { TaskDetailView, type TaskDetailViewProps } from "./task-detail-view.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Connects `TaskDetailView`'s `renderDescription` and `renderHistoryPanel` seams to
// `TaskCollabDescriptionEditor` and `TaskDescriptionHistoryPanel` (SIGO-655).

export interface TaskDetailCollabShellProps extends Omit<
  TaskDetailViewProps,
  "renderDescription" | "renderHistoryPanel"
> {
  readonly task: TaskRow;
}

export function TaskDetailCollabShell(props: TaskDetailCollabShellProps) {
  const { task, now: fixedNow } = props;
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
  } = useWorkspaceTasksSession();

  const statusesQuery = useWorkspaceTaskStatuses(session);
  const currentStatus = statusesQuery.items.find((status) => status.id === task.statusId);
  const isClosedTask =
    currentStatus?.category === "completed" || currentStatus?.category === "canceled";

  const memberSelf = members.find((member) => member.you || member.accountId === currentAccountId);
  const currentUser = {
    accountId: currentAccountId,
    name: memberSelf?.name ?? "Member",
  };

  const roomId = formatTaskDescriptionRoomId(task.id);

  const [revisions, setRevisions] = useState<readonly CollabRevisionSummary[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [revisionsError, setRevisionsError] = useState<string | null>(null);
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const [previewRevision, setPreviewRevision] = useState<CollabRevisionDetail | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [trackedTaskId, setTrackedTaskId] = useState(task.id);

  if (task.id !== trackedTaskId) {
    setTrackedTaskId(task.id);
    setRevisions([]);
    setRevisionsError(null);
    setSelectedRevisionId(null);
    setPreviewRevision(null);
    setRestoring(false);
  }

  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);

  const loadRevisions = useEffectEvent(async () => {
    if (!serviceOrigin) return;
    setLoadingRevisions(true);
    setRevisionsError(null);
    try {
      const next = await listCollabRevisions({
        serviceOrigin,
        workspaceId: workspace.id,
        roomId,
        getToken: getAuthToken,
      });
      setRevisions(next);
    } catch (error: unknown) {
      setRevisionsError(
        error instanceof Error ? error.message : "Could not load description history.",
      );
    } finally {
      setLoadingRevisions(false);
    }
  });

  async function handleSelectRevision(revision: CollabRevisionSummary) {
    setSelectedRevisionId(revision.id);
    try {
      const detail = await getCollabRevision({
        serviceOrigin,
        workspaceId: workspace.id,
        roomId,
        revisionId: revision.id,
        getToken: getAuthToken,
      });
      setPreviewRevision(detail);
    } catch (error: unknown) {
      showInfoToast(
        error instanceof Error ? error.message : "Could not load that description revision.",
      );
    }
  }

  async function handleRestoreRevision(onCloseHistory: () => void) {
    if (!previewRevision || !canMutate || restoring) return;
    setRestoring(true);
    try {
      const restored = await restoreCollabRevision({
        serviceOrigin,
        workspaceId: workspace.id,
        roomId,
        revisionId: previewRevision.id,
        getToken: getAuthToken,
      });
      setPreviewRevision(null);
      setSelectedRevisionId(null);
      await loadRevisions();
      onCloseHistory();
      showInfoToast(`Restored description as revision ${String(restored.revision.revisionNumber)}`);
    } catch (error: unknown) {
      showInfoToast(
        error instanceof Error ? error.message : "Could not restore description revision.",
      );
    } finally {
      setRestoring(false);
    }
  }

  const now = fixedNow ?? clockNow;
  const latestRevisionId = revisions[0]?.id ?? null;

  function handleHistoryOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      void loadRevisions();
    } else {
      setSelectedRevisionId(null);
      setPreviewRevision(null);
    }
  }

  return (
    <TaskDetailView
      {...props}
      onHistoryOpenChange={handleHistoryOpenChange}
      renderDescription={({ task: slotTask, readOnly, historyOpen, onCloseHistory }) => {
        const activePreview: TaskDescriptionHistoryPreview | null =
          historyOpen && previewRevision
            ? {
                revision: previewRevision,
                ...buildRevisionPreviewMeta(previewRevision, members, currentAccountId),
                isCurrent: previewRevision.id === latestRevisionId,
                restoring,
                onRestore: () => void handleRestoreRevision(onCloseHistory),
              }
            : null;

        return (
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
          />
        );
      }}
      renderHistoryPanel={({ task: slotTask, onClose }) => (
        <TaskDescriptionHistoryPanel
          taskId={slotTask.id}
          revisions={revisions}
          loading={loadingRevisions}
          error={revisionsError}
          selectedRevisionId={selectedRevisionId}
          members={members}
          currentAccountId={currentAccountId}
          now={now}
          onSelectRevision={(rev) => void handleSelectRevision(rev)}
          onClose={onClose}
          onRetry={() => void loadRevisions()}
        />
      )}
    />
  );
}
