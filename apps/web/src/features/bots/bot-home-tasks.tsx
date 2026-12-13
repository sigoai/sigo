import {
  formatTaskWaitingTag,
  groupBotTasksForHome,
  type BotDecisionCardView,
  type BotTask,
} from "@sigo/bots/contract";
import { CheckCircle2, ChevronRight, Circle } from "lucide-react";
import { useState } from "react";

import { StatusDot, cn } from "../../ui/index.ts";

function TaskRow({
  task,
  pendingKind,
  first,
  onSelect,
}: {
  task: BotTask;
  pendingKind?: BotDecisionCardView["kind"] | undefined;
  first: boolean;
  onSelect: (taskId: string) => void;
}) {
  const tag =
    task.status === "waiting"
      ? formatTaskWaitingTag(task.waitingReason)
      : task.status === "needs_you"
        ? pendingKind === "delivery"
          ? "To review"
          : pendingKind === "guardrail"
            ? "Guardrail"
            : pendingKind === "error"
              ? "Failed"
              : pendingKind === "question"
                ? "Question"
                : "Needs you"
        : undefined;

  return (
    <button
      type="button"
      data-slot="bot-home-task-row"
      data-task-id={task.id}
      data-task-status={task.status}
      onClick={() => onSelect(task.id)}
      className={cn(
        "flex h-10 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
        !first && "border-t border-line-hair",
      )}
    >
      <span className="grid size-3.5 flex-none place-items-center">
        {task.status === "needs_you" ? (
          <StatusDot status="attention" variant="dot" />
        ) : task.status === "in_progress" || task.status === "waiting" ? (
          <StatusDot status="active" variant="dot" />
        ) : task.status === "done" ? (
          <CheckCircle2 aria-hidden="true" className="size-3.5 text-status-done" />
        ) : (
          <Circle aria-hidden="true" className="size-3 text-fg-subtle" />
        )}
      </span>
      <span className="flex-none font-mono text-caption text-fg-subtle">#{task.number}</span>
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      {tag && <span className="flex-none text-label text-fg-subtle">{tag}</span>}
    </button>
  );
}

/**
 * Tasks tab of the Bot home panel: `Needs you`, `In progress`, `Planned`, and folded `Done N`.
 */
export function BotHomeTasksTab({
  tasks,
  decisionCards,
  onSelectTask,
}: {
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly onSelectTask: (taskId: string) => void;
}) {
  const [doneExpanded, setDoneExpanded] = useState(false);
  const groups = groupBotTasksForHome(tasks);
  const pendingKindByTaskId = new Map<string, BotDecisionCardView["kind"]>();
  for (const card of decisionCards) {
    if (card.status === "pending" && card.taskId && !pendingKindByTaskId.has(card.taskId)) {
      pendingKindByTaskId.set(card.taskId, card.kind);
    }
  }
  const taskSections = [
    { id: "needs_you", label: "Needs you", items: groups.needsYou },
    { id: "in_progress", label: "In progress", items: groups.inProgress },
    { id: "planned", label: "Planned", items: groups.planned },
  ].filter((section) => section.items.length > 0);

  return (
    <div className="flex flex-col gap-4.5">
      {taskSections.length === 0 && groups.done.length === 0 && (
        <section aria-label="Tasks" className="flex flex-col gap-2">
          <h3 className="m-0 px-1 text-body font-bold text-fg">Tasks</h3>
          <div className="rounded-card bg-fill-regular px-3.5 py-4 text-body text-fg-subtle">
            No tasks yet. Send a message in the conversation to assign work.
          </div>
        </section>
      )}
      {taskSections.map((section) => (
        <section key={section.id} aria-label={section.label} className="flex flex-col gap-1.5">
          <h3 className="m-0 px-1 text-body font-bold text-fg">
            {section.label}{" "}
            <span className="font-normal text-fg-subtle">{section.items.length}</span>
          </h3>
          <div className="overflow-hidden rounded-card bg-fill-regular">
            {section.items.map((task, idx) => (
              <TaskRow
                key={task.id}
                task={task}
                pendingKind={pendingKindByTaskId.get(task.id)}
                first={idx === 0}
                onSelect={onSelectTask}
              />
            ))}
          </div>
        </section>
      ))}
      {groups.done.length > 0 && (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          <button
            type="button"
            aria-expanded={doneExpanded}
            data-slot="bot-home-done-toggle"
            onClick={() => setDoneExpanded((open) => !open)}
            className="flex h-10 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-body text-fg-muted transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <CheckCircle2 aria-hidden="true" className="size-3.5 flex-none text-status-done" />
            <span className="flex-1">Done {groups.done.length}</span>
            <ChevronRight
              aria-hidden="true"
              className={cn("size-3 transition-transform", doneExpanded && "rotate-90")}
            />
          </button>
          {doneExpanded &&
            groups.done.map((task) => (
              <TaskRow key={task.id} task={task} first={false} onSelect={onSelectTask} />
            ))}
        </div>
      )}
    </div>
  );
}
