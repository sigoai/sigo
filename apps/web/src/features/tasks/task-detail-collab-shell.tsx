import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { resolveTaskStatus, type TaskRow } from "@sigo/tasks/contract";
import { useWorkspaceTaskStatuses } from "@sigo/tasks/headless";

import { useEarlierVersions } from "../workspaces/versions/use-earlier-versions.tsx";
import { TaskCollabDescriptionEditor } from "./task-collab-description-editor.tsx";
import { TaskDescriptionConversionNotices } from "./task-description-conversion-notices.tsx";
import { TaskDetailView, type TaskDetailViewProps } from "./task-detail-view.tsx";
import { FloatOverTaskPage } from "./task-page-scroll.tsx";
import { useTaskListClock } from "./use-task-list-clock.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export interface TaskDetailCollabShellProps extends Omit<
  TaskDetailViewProps,
  "renderDescription" | "renderHistoryPanel"
> {
  readonly task: TaskRow;
}

export function TaskDetailCollabShell(props: TaskDetailCollabShellProps) {
  return <TaskWithVersions key={props.task.id} {...props} />;
}
function TaskWithVersions(props: TaskDetailCollabShellProps) {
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

  const history = useEarlierVersions(
    roomId,
    { authorId: task.createdAt === task.updatedAt ? task.createdBy : null, at: task.updatedAt },
    useTaskListClock(fixedNow),
  );
  return (
    <TaskDetailView
      {...props}
      onHistoryOpenChange={history.changeOpen}
      onShowHistory={history.showList}
      renderDescription={({
        task: slotTask,
        readOnly,
        onShowSubTasks,
        answer,
        onChecklistStand,
      }) => {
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
              preview={history.preview}
              answer={answer}
              onChecklistStand={onChecklistStand}
              onSessionChange={history.setRoom}
              onActiveRoomChange={setCollabRoomActive}
              onConvertSelection={
                descriptionConversion
                  ? (selection) => descriptionConversion.start(slotTask.id, selection)
                  : undefined
              }
            />
            <FloatOverTaskPage>{history.card}</FloatOverTaskPage>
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
      renderHistoryPanel={({ isNarrow, onClose }) => history.panel(isNarrow, onClose)}
    />
  );
}
