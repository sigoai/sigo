import { type TaskRow } from "@sigo/tasks/contract";
import {
  DELETE_OUTCOME_MUTATION,
  MARK_MET_MUTATION,
  MOVE_OUTCOME_MUTATION,
  REOPEN_OUTCOME_MUTATION,
  type ProjectOutcome,
} from "@sigo/workspaces/contract";
import { MoreHorizontal } from "lucide-react";
import { useRef, type ReactNode } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import type { useProjectOutcomes } from "./use-project-outcomes.ts";

function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const owner = useRef<HTMLElement | null>(null);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) owner.current = trigger.current?.closest("[data-slot=project-detail]") ?? null;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          size="small"
          variant="ghost"
          iconOnly
          tabIndex={-1}
          aria-label={label}
          data-project-menu=""
          className="size-7 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={label}
        className="w-48"
        onCloseAutoFocus={(event) => {
          const field = owner.current?.querySelector<HTMLTextAreaElement>(
            "textarea[data-project-draft]",
          );
          if (field) {
            event.preventDefault();
            field.focus();
          } else if (
            trigger.current &&
            document.activeElement?.getAttribute("aria-label") !== "Task"
          ) {
            event.preventDefault();
            trigger.current
              .closest(".group")
              ?.querySelector<HTMLButtonElement>("[data-project-row]")
              ?.focus();
          }
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function OutcomeMenu({
  outcome,
  outcomes,
  actions,
  edit,
  addTask,
}: {
  outcome: ProjectOutcome;
  outcomes: readonly ProjectOutcome[];
  actions: ReturnType<typeof useProjectOutcomes>;
  edit: () => void;
  addTask: () => void;
}) {
  const index = outcomes.indexOf(outcome);
  const before = outcomes[index - 1];
  const after = outcomes[index + 1];
  const input = { id: outcome.id, projectId: outcome.projectId };
  return (
    <RowMenu label={`Outcome actions: ${outcome.sentence}`}>
      <DropdownMenuItem onSelect={edit}>Edit</DropdownMenuItem>
      <DropdownMenuItem onSelect={addTask}>Add Task</DropdownMenuItem>
      {before && (
        <DropdownMenuItem
          onSelect={() =>
            actions.send({ type: MOVE_OUTCOME_MUTATION, input: { ...input, beforeId: before.id } })
          }
        >
          Move up
        </DropdownMenuItem>
      )}
      {after && (
        <DropdownMenuItem
          onSelect={() =>
            actions.send({ type: MOVE_OUTCOME_MUTATION, input: { ...input, afterId: after.id } })
          }
        >
          Move down
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {outcome.metAt === null ? (
        <DropdownMenuItem onSelect={() => actions.mark(input, MARK_MET_MUTATION)}>
          Mark as met
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem onSelect={() => actions.mark(input, REOPEN_OUTCOME_MUTATION)}>
          Not met yet
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        onSelect={() => actions.send({ type: DELETE_OUTCOME_MUTATION, input })}
      >
        Remove
      </DropdownMenuItem>
    </RowMenu>
  );
}

export function ProjectTaskMenu({
  task,
  outcomes,
  open,
}: {
  task: TaskRow;
  outcomes: readonly ProjectOutcome[];
  open: () => void;
}) {
  const { updateTask } = useWorkspaceTasksSession();
  const move = (outcomeId: string | null) => updateTask(task, { outcomeId }, `Moved ${task.title}`);
  return (
    <RowMenu label={`Task actions: ${task.title}`}>
      <DropdownMenuItem onSelect={open}>Open Task</DropdownMenuItem>
      {task.parentTaskId === null && (outcomes.length > 0 || task.outcomeId !== null) && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Move to...</DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label="Move to..." className="w-72">
            {outcomes.map((outcome) => (
              <DropdownMenuItem
                key={outcome.id}
                disabled={outcome.id === task.outcomeId}
                onSelect={() => move(outcome.id)}
              >
                <span className="wrap-anywhere">{outcome.sentence}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem disabled={task.outcomeId === null} onSelect={() => move(null)}>
              Not sorted yet
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </RowMenu>
  );
}
