import { type LocalTaskHome, type LocalTaskHomeRow } from "@sigo/bots/contract";
import { Ellipsis } from "lucide-react";
import { useState } from "react";

import { StatusDot } from "../../ui/index.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
  ShowAllRow,
} from "./bot-settings-section.tsx";

type TaskGroup = Exclude<keyof LocalTaskHome, "results">;

function TaskRow({
  task,
  group,
  onOpen,
  onDetails,
}: {
  readonly task: LocalTaskHomeRow;
  readonly group: TaskGroup;
  /** Undefined when there is nothing more to see of it. */
  readonly onOpen: (() => void) | undefined;
  /** Set when a press shows something else than the words of the Task. */
  readonly onDetails: (() => void) | undefined;
}) {
  const row = (
    <button
      type="button"
      data-slot="bot-home-task-row"
      data-task-id={task.id}
      data-task-group={group}
      disabled={!onOpen}
      onClick={onOpen}
      className={BOT_SETTINGS_ROW_BUTTON_CLASS}
    >
      <BotSettingsRowText title={task.title} sub={task.note} strong={group === "needsYou"} />
      {group === "needsYou" && <StatusDot status="attention" variant="dot" className="size-1.75" />}
      {group === "working" && <StatusDot status="active" spin />}
    </button>
  );
  if (!onDetails) return row;
  return (
    <div className="flex items-center">
      <div className="min-w-0 flex-1">{row}</div>
      <button
        type="button"
        aria-label={`Details of ${task.title}`}
        onClick={onDetails}
        className="grid size-7 flex-none cursor-pointer place-items-center rounded-row border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <Ellipsis aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

/** Tasks (DeskBotMaterials `view=tasks|tasksEmpty`): what needs you, what goes on, what waits and what is done. */
export function BotHomeTasksTab({
  botName,
  home,
  unread,
  openTask,
  openDetails,
  onWrite,
}: {
  readonly botName: string;
  readonly home: LocalTaskHome;
  /** Why the Tasks are not known here, and what can be done about it. */
  readonly unread?: { readonly text: string; readonly onRetry?: () => void } | undefined;
  /** What a press on a Task does, when there is something to see. */
  readonly openTask: (taskId: string) => (() => void) | undefined;
  /** Shows the words of an open Task, which can be changed there. */
  readonly openDetails: (taskId: string) => void;
  /** Gives the keyboard to the message field. */
  readonly onWrite: () => void;
}) {
  const [allDone, setAllDone] = useState(false);
  const { needsYou, working, nobodyWorking, done } = home;
  const sections = [
    { group: "needsYou", label: "Needs you", items: needsYou, more: 0 },
    { group: "working", label: "Working", items: working, more: 0 },
    { group: "nobodyWorking", label: "Nobody working", items: nobodyWorking, more: 0 },
    {
      group: "done",
      label: "Done",
      items: allDone ? done : done.slice(0, 1),
      more: allDone || done.length < 2 ? 0 : done.length,
    },
  ] as const;
  const shown = sections.filter((section) => section.items.length > 0);
  if (shown.length === 0) {
    const [title, text, action, onAction] = unread
      ? ["Tasks are not here", unread.text, "Try again", unread.onRetry]
      : [
          "No tasks yet",
          `Tell ${botName} what to do. Each thing it takes on shows up here.`,
          `Write to ${botName}`,
          onWrite,
        ];
    return (
      <div
        data-slot="bot-home-tasks-empty"
        className="flex flex-1 flex-col items-center justify-center px-6 pb-11 text-center"
      >
        <p className="m-0 text-body-xl leading-5.5 font-semibold text-fg">{title}</p>
        <p className="m-0 mt-1 mb-3.5 text-body text-fg-muted">{text}</p>
        {onAction && (
          <button type="button" onClick={onAction} className={BOT_SETTINGS_PILL_ACTION_CLASS}>
            {action}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5.5">
      {shown.map(({ group, label, items, more }) => (
        <BotSettingsSection key={group} label={label}>
          {items.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              group={group}
              onOpen={
                group === "working" || group === "nobodyWorking"
                  ? () => openDetails(task.id)
                  : openTask(task.id)
              }
              onDetails={group === "needsYou" ? () => openDetails(task.id) : undefined}
            />
          ))}
          {more > 0 && (
            <ShowAllRow count={more} slot="bot-home-done-toggle" onShow={() => setAllDone(true)} />
          )}
        </BotSettingsSection>
      ))}
    </div>
  );
}
