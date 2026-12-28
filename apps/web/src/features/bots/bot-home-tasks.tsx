import type { LocalTaskHome, LocalTaskRow } from "@sigo/bots/contract";
import type { UnreadTasks } from "@sigo/bots/headless";
import { Check } from "lucide-react";
import { useState, type ReactNode } from "react";

import { AgentMark, NobodyMark, TaskSign } from "../../ui/index.ts";
import { BotHomePage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
  ShowAllRow,
} from "./bot-settings-section.tsx";

/** Done Tasks shown before "Show all". */
const RECENT_DONE = 3;

/**
 * Tasks (DeskBotMaterials `view=tasks|tasksEmpty`, decision 0225): what goes on now, what nobody started and what is
 * done. The rows are the ones of the conversation.
 */
export function LocalTasksView({
  botName,
  home,
  unread,
  reading,
  onOpen,
  onWrite,
}: {
  readonly botName: string;
  readonly home: LocalTaskHome;
  /** Why there is nothing to show, while the Tasks were not read. */
  readonly unread: UnreadTasks | undefined;
  /** They are on their way, so nothing is wrong yet. */
  readonly reading: boolean;
  readonly onOpen: (taskId: string) => void;
  readonly onWrite: () => void;
}) {
  const [allDone, setAllDone] = useState(false);
  const { now, notStarted, done } = home;
  const shownDone = allDone ? done : done.slice(0, RECENT_DONE);

  let nothing: ReactNode;
  if (unread) {
    nothing = (
      <Nothing title={reading ? undefined : "Tasks are not here"} text={unread.text}>
        {unread.onRetry && (
          <button type="button" onClick={unread.onRetry} className={BOT_SETTINGS_PILL_ACTION_CLASS}>
            Try again
          </button>
        )}
      </Nothing>
    );
  } else if (now.length + notStarted.length + done.length === 0) {
    nothing = (
      <Nothing
        title="No tasks yet"
        text={`Tell ${botName} what to do. Each thing it takes on shows up here.`}
      >
        <button type="button" onClick={onWrite} className={BOT_SETTINGS_PILL_ACTION_CLASS}>
          Write to {botName}
        </button>
      </Nothing>
    );
  }

  return (
    <BotHomePage title={BOT_HOME_TITLES.tasks}>
      {nothing}
      {now.length > 0 && (
        <BotSettingsSection label="Now" quiet>
          {now.map((task) => (
            <TaskRow key={task.id} task={task} onOpen={onOpen} />
          ))}
        </BotSettingsSection>
      )}
      {notStarted.length > 0 && (
        <BotSettingsSection label="Not started">
          {notStarted.map((task) => (
            <TaskRow key={task.id} task={task} onOpen={onOpen} />
          ))}
        </BotSettingsSection>
      )}
      {done.length > 0 && (
        <BotSettingsSection label="Done">
          {shownDone.map((task) => (
            <TaskRow key={task.id} task={task} done onOpen={onOpen} />
          ))}
          {shownDone.length < done.length && (
            <ShowAllRow
              count={done.length}
              slot="bot-tasks-show-all"
              onShow={() => setAllDone(true)}
            />
          )}
        </BotSettingsSection>
      )}
    </BotHomePage>
  );
}

function TaskRow({
  task: { id, title, line, sign, agent },
  done = false,
  onOpen,
}: {
  readonly task: LocalTaskRow;
  readonly done?: boolean;
  readonly onOpen: (taskId: string) => void;
}) {
  let mark: ReactNode;
  if (done) mark = <Check className="size-4 text-status-done" />;
  else if (agent) mark = <AgentMark agent={agent} fallback="agent" className="size-4.5" />;
  else mark = <NobodyMark className="size-2.75" />;
  return (
    <button
      type="button"
      data-slot="bot-task-row"
      data-task-id={id}
      onClick={() => onOpen(id)}
      className={BOT_SETTINGS_ROW_BUTTON_CLASS}
    >
      <span aria-hidden="true" className="grid w-4.5 flex-none place-items-center">
        {mark}
      </span>
      <BotSettingsRowText
        title={title}
        sub={line}
        tone={sign === "needs" ? "loud" : "quiet"}
        strong={!done}
        soft={done}
      />
      <TaskSign sign={sign} />
    </button>
  );
}

function Nothing({
  title,
  text,
  children,
}: {
  readonly title: string | undefined;
  readonly text: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-1 px-6 pb-11 text-center text-body"
    >
      {title && <p className="m-0 text-body-xl font-semibold text-fg">{title}</p>}
      <p className="m-0 mb-2.5 text-pretty text-fg-muted">{text}</p>
      {children}
    </div>
  );
}
