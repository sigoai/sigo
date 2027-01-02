import { endTaskWorkOptimistically } from "@sigo/tasks/client";
import { assigneeAccountId, type TaskRow, type TaskWork } from "@sigo/tasks/contract";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { FACT_LINE_BUTTON_CLASS } from "./task-detail-properties-parts.tsx";
import { useTaskWorkConfirmation } from "./task-work-confirmation.tsx";
import { TaskWorkSummary } from "./task-work-summary.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";
import { formatTaskRef } from "./workspace-tasks-sync-helpers.ts";

/**
 * Who works on the Task. The person whose work it is can end it here, which is the only way on the
 * page when the agent of a desktop app is gone (DeskTaskDetail `agent-menu`, Decision 0065).
 */
export function TaskAgentProperty({
  task,
  work,
  now,
  detail = false,
}: {
  readonly task: TaskRow;
  readonly work: TaskWork;
  readonly now: number;
  readonly detail?: boolean;
}) {
  const { session, members, currentAccountId, canMutate, workspaceKey, showInfoToast } =
    useWorkspaceTasksSession();
  const confirmation = useTaskWorkConfirmation(members, (id) =>
    id === task.id ? task : undefined,
  );
  const summary = <TaskWorkSummary work={work} now={now} detail={detail} />;
  if (!canMutate || !session || assigneeAccountId(task.assignee) !== currentAccountId)
    return summary;

  const endWork = () => {
    // The Service refuses it when the work ended meanwhile, and that has a notice of its own.
    void endTaskWorkOptimistically(session, task.id, work).catch(() => undefined);
    showInfoToast(`Work on ${formatTaskRef(task, workspaceKey)} ended`);
  };
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Agent: ${work.agentName} on ${work.environmentName}`}
            className={
              detail
                ? "flex w-full min-w-0 cursor-pointer rounded-row border-0 bg-transparent p-0 text-left text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
                : FACT_LINE_BUTTON_CLASS
            }
          >
            {summary}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={detail ? "end" : "start"} className="w-52">
          <DropdownMenuItem onSelect={() => confirmation.requestEnd(task, endWork)}>
            End work…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {confirmation.dialog}
    </>
  );
}
