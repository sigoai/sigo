import { assigneeAccountId, type TaskRow, type TaskBoardMember } from "@sigo/tasks/contract";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Kbd,
} from "../../ui/index.ts";
import { isAppleTaskKeyboard, isTaskComposingKey } from "./task-undo-stack.ts";

export function useTaskWorkConfirmation(
  members: readonly TaskBoardMember[],
  currentTask: (id: string) => TaskRow | undefined,
) {
  const [pending, setPending] = useState<{
    tasks: readonly TaskRow[];
    accountId: string | null;
    apply: () => void;
  }>();
  function request(tasks: readonly TaskRow[], accountId: string | null, apply: () => void) {
    if (tasks.some((task) => task.work && assigneeAccountId(task.assignee) !== accountId)) {
      setPending({ tasks, accountId, apply });
    } else apply();
  }
  const target = members.find((member) => member.accountId === pending?.accountId);
  const unchanged = pending?.tasks.every((original) => {
    const current = currentTask(original.id);
    return current && current.work?.id === original.work?.id;
  });
  if (pending && (!unchanged || (pending.accountId !== null && !target))) setPending(undefined);
  const dialog = pending && unchanged && (pending.accountId === null || target) && (
    <TaskWorkConfirmation
      tasks={pending.tasks.filter(
        (task) => task.work && assigneeAccountId(task.assignee) !== pending.accountId,
      )}
      count={pending.tasks.length}
      assigneeName={target?.name ?? null}
      onCancel={() => setPending(undefined)}
      onConfirm={() => {
        setPending(undefined);
        pending.apply();
      }}
    />
  );
  return { request, dialog };
}

function TaskWorkConfirmation({
  tasks,
  count,
  assigneeName,
  onCancel,
  onConfirm,
}: {
  readonly tasks: readonly TaskRow[];
  readonly count: number;
  readonly assigneeName: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const several = count > 1;
  const subject = several ? `${count} Tasks` : (tasks[0]?.identifier ?? "this Task");
  const title = assigneeName ? `Assign ${subject} to ${assigneeName}?` : `Unassign ${subject}?`;
  const action = assigneeName ? `Assign to ${assigneeName}` : "Unassign";
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent
        className="max-h-[90dvh] gap-0 overflow-y-auto bg-surface-popover p-6 text-body leading-5 wrap-anywhere data-[size=default]:sm:max-w-100"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (
            event.key !== "Enter" ||
            !(event.metaKey || event.ctrlKey) ||
            event.repeat ||
            isTaskComposingKey(event.nativeEvent)
          )
            return;
          event.preventDefault();
          onConfirm();
        }}
      >
        <AlertDialogTitle className="m-0 text-title leading-6 font-semibold">
          {title}
        </AlertDialogTitle>
        <AlertDialogDescription className="mt-1.5 text-body leading-5">
          {tasks.map(
            ({ identifier, work }) =>
              work && (
                <span key={work.id} className="block">
                  This ends the work of {work.agentName} on {work.environmentName}
                  {several && identifier ? ` for ${identifier}` : ""}. Its terminal and files stay
                  there.
                </span>
              ),
          )}
        </AlertDialogDescription>
        <footer className="mt-6 flex flex-wrap justify-end gap-2">
          <AlertDialogCancel variant="ghost" className="h-8 text-body">
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            className="h-8 gap-2 text-body"
            onClick={onConfirm}
          >
            {action}
            <Kbd variant="plain" aria-hidden="true">
              {isAppleTaskKeyboard ? "⌘⏎" : "Ctrl+Enter"}
            </Kbd>
          </AlertDialogAction>
        </footer>
      </AlertDialogContent>
    </AlertDialog>
  );
}
