import {
  formatBotRelativeTime,
  groupBotTasksForHome,
  type BotDecisionCardView,
  type BotTask,
} from "@sigo/bots/contract";
import { useState } from "react";

import { StatusDot } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
  ShowAllRow,
} from "./bot-settings-section.tsx";

const NEEDS_YOU_FOR: Record<BotDecisionCardView["kind"], string> = {
  delivery: "to review",
  guardrail: "asks first",
  question: "has a question",
  error: "failed",
  setting: "asks first",
};

const WAITS_FOR: Record<NonNullable<BotTask["waitingReason"]>, string> = {
  ci: "waits for the checks",
  review: "waits for a review",
  local_release: "waits for this computer",
  quota: "waits for cloud time",
  other: "waits",
};

/** What there is to say about a task after its number. */
function taskNote(task: BotTask, pending: BotDecisionCardView["kind"] | undefined, now: number) {
  const since = formatBotRelativeTime(task.completedAt ?? task.updatedAt, now);
  if (task.status === "needs_you") return pending ? `${NEEDS_YOU_FOR[pending]} · ${since}` : since;
  if (task.status === "waiting")
    return task.waitingReason ? WAITS_FOR[task.waitingReason] : "waits";
  return task.status === "planned" ? undefined : since;
}

function TaskRow({
  task,
  pendingKind,
  now,
  onSelect,
}: {
  readonly task: BotTask;
  readonly pendingKind?: BotDecisionCardView["kind"] | undefined;
  readonly now: number;
  readonly onSelect: (taskId: string) => void;
}) {
  const note = taskNote(task, pendingKind, now);
  const needsYou = task.status === "needs_you";
  return (
    <button
      type="button"
      data-slot="bot-home-task-row"
      data-task-id={task.id}
      data-task-status={task.status}
      onClick={() => onSelect(task.id)}
      className={BOT_SETTINGS_ROW_BUTTON_CLASS}
    >
      <BotSettingsRowText
        title={task.title}
        sub={note ? `#${task.number} · ${note}` : `#${task.number}`}
        strong={needsYou}
      />
      {needsYou && <StatusDot status="attention" variant="dot" className="size-1.75" />}
      {(task.status === "in_progress" || task.status === "waiting") && (
        <StatusDot status="active" spin />
      )}
    </button>
  );
}

/** Tasks (DeskBotMaterials `view=tasks|tasksEmpty`): what needs you, what goes on, what is planned and done. */
export function BotHomeTasksTab({
  botName,
  tasks,
  decisionCards,
  onSelectTask,
  onWrite,
}: {
  readonly botName: string;
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly onSelectTask: (taskId: string) => void;
  /** Gives the keyboard to the message field. */
  readonly onWrite: () => void;
}) {
  const now = useNow();
  const [allDone, setAllDone] = useState(false);
  const groups = groupBotTasksForHome(tasks);
  const done = groups.done.toSorted(
    (a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt),
  );
  const pendingKindByTaskId = new Map<string, BotDecisionCardView["kind"]>();
  for (const card of decisionCards) {
    if (card.status === "pending" && card.taskId && !pendingKindByTaskId.has(card.taskId)) {
      pendingKindByTaskId.set(card.taskId, card.kind);
    }
  }
  const sections = [
    { label: "Needs you", items: groups.needsYou, more: 0 },
    { label: "Working", items: groups.inProgress, more: 0 },
    { label: "Planned", items: groups.planned, more: 0 },
    {
      label: "Done",
      items: allDone ? done : done.slice(0, 1),
      more: allDone || done.length < 2 ? 0 : done.length,
    },
  ].filter((section) => section.items.length > 0);
  if (sections.length === 0) {
    return (
      <div
        data-slot="bot-home-tasks-empty"
        className="flex flex-1 flex-col items-center justify-center px-6 pb-11 text-center"
      >
        <p className="m-0 text-body-xl leading-5.5 font-semibold text-fg">No tasks yet</p>
        <p className="m-0 mt-1 mb-3.5 text-body text-fg-muted">
          Tell {botName} what to do. Each thing it takes on shows up here.
        </p>
        <button type="button" onClick={onWrite} className={BOT_SETTINGS_PILL_ACTION_CLASS}>
          Write to {botName}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5.5">
      {sections.map((section) => (
        <BotSettingsSection key={section.label} label={section.label}>
          {section.items.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              pendingKind={pendingKindByTaskId.get(task.id)}
              now={now}
              onSelect={onSelectTask}
            />
          ))}
          {section.more > 0 && (
            <ShowAllRow
              count={section.more}
              slot="bot-home-done-toggle"
              onShow={() => setAllDone(true)}
            />
          )}
        </BotSettingsSection>
      ))}
    </div>
  );
}
