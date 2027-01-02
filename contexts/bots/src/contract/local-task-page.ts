// The page of one Task: what it is, when it is done, and what happened from now back to the start (decision 0225).
import { formatBotRelativeTime } from "./bot-helpers.ts";
import { botReplyText } from "./bot-summary-schemas.ts";
import type { BotConversationItem } from "./conversation-schemas.ts";
import type { BotAgentDriver } from "./core-schemas.ts";
import { aboutOf } from "./lending-view.ts";
import {
  agentLabel,
  agentOf,
  localTaskResult,
  localTaskRow,
  type LocalTaskResultRow,
  type LocalTaskRowContext,
} from "./local-task-home.ts";
import type { CoreTerminalRef, LocalTask, TaskAttempt } from "./local-tasks.ts";
import { checklistItems } from "./review-checklist.ts";

/** Who had a part in it: the owner, the Bot, or an agent. */
export type TaskMomentBy = "you" | "bot" | BotAgentDriver | "unknown";

export interface TaskMoment {
  readonly key: string;
  readonly by: TaskMomentBy;
  readonly text: string;
  /** Words of a person, an agent or a program. Never Markdown. */
  readonly said?: string;
  /** What the Bot wrote to its owner, in Markdown. */
  readonly wrote?: string;
  /** The Attempt whose requests the Bot answered. */
  readonly answersOf?: string;
  /** Unset for what is true now. */
  readonly when?: string;
  readonly sign?: "needs" | "working";
  /** The place of a message in the conversation of the Task. */
  readonly seq?: number;
}

export interface LocalTaskPage {
  readonly title: string;
  readonly about: string;
  readonly checks: readonly { readonly text: string; readonly met: boolean }[];
  /** Such as `2 of 3`. Unset while there is no result to check. */
  readonly checked?: string;
  /** From now back to the start. */
  readonly moments: readonly TaskMoment[];
  /** Where its agent works, for as long as Sigo has the terminal. */
  readonly terminal?: CoreTerminalRef;
  /** What its last agent did, once there is no terminal to look at. */
  readonly work?: TaskWorkRef;
  readonly result?: LocalTaskResultRow;
}

/** What an agent did whose terminal is gone, to be read. */
export interface TaskWorkRef {
  readonly taskId: string;
  readonly attemptId: string;
  /** The app id of the agent. */
  readonly agent: string;
  readonly agentName: string;
  readonly endedAt?: number;
}

export function localTaskPage(
  task: LocalTask,
  context: LocalTaskRowContext & { readonly botName: string },
  /** The conversation of the Bot and its owner about the Task. */
  said: readonly BotConversationItem[] = [],
): LocalTaskPage {
  const { line, sign } = localTaskRow(task, context);
  const last = task.attempts.at(-1);
  const revision = task.revisions.at(-1);
  const items = revision && checklistItems(task, revision);
  const checks = items
    ? items.map(({ text, verdict }) => ({ text, met: verdict === "met" }))
    : task.checklist.map((text) => ({ text, met: false }));
  const over = task.state === "done" || task.state === "canceled";
  const terminal = over ? undefined : last && heldTerminal(last);
  const work = terminal ? undefined : lastWork(task, context.agent);
  const result = localTaskResult(task);
  const past = [
    ...task.attempts.flatMap((attempt, place) => attemptMoments(task, attempt, place, context)),
    ...said.flatMap((item) => messageMoments(item, context)),
  ]
    .toSorted((a, b) => b.at - a.at)
    .map(({ moment }) => moment);
  return {
    title: task.title,
    about: aboutOf(task.description),
    checks,
    ...(items &&
      items.length > 0 && {
        checked: `${checks.filter(({ met }) => met).length} of ${checks.length}`,
      }),
    moments: [
      ...(line && last
        ? [{ key: "now", by: agentOf(last, context.agent), text: line, ...(sign && { sign }) }]
        : []),
      ...past,
    ],
    ...(terminal && { terminal }),
    ...(work && { work }),
    ...(result && { result }),
  };
}

function heldTerminal({ lentTerminal, botTerminal }: TaskAttempt): CoreTerminalRef | undefined {
  if (lentTerminal) return lentTerminal;
  if (!botTerminal?.inUse) return undefined;
  return { coreId: botTerminal.coreId, terminalId: botTerminal.terminalId };
}

function lastWork({ id, attempts }: LocalTask, driver: BotAgentDriver): TaskWorkRef | undefined {
  const attempt = attempts.findLast(({ workAgent }) => workAgent);
  if (!attempt?.workAgent) return undefined;
  return {
    taskId: id,
    attemptId: attempt.id,
    agent: attempt.workAgent,
    agentName: agentLabel(agentOf(attempt, driver)),
    ...(attempt.endedAt !== undefined && { endedAt: attempt.endedAt }),
  };
}

/** What was said, and nothing about how the Bot came to say it. */
function messageMoments(
  item: BotConversationItem,
  { botName, now }: { readonly botName: string; readonly now: number },
): readonly PastMoment[] {
  const when = formatBotRelativeTime(item.createdAt, now);
  if (item.kind === "user_message")
    return [
      {
        at: item.createdAt,
        moment: {
          key: item.id,
          by: "you",
          text: "You wrote",
          said: item.text,
          when,
          seq: item.seq,
        },
      },
    ];
  const wrote = item.kind === "assistant_message" ? botReplyText(item.parts) : "";
  if (!wrote) return [];
  return [
    {
      at: item.createdAt,
      moment: { key: item.id, by: "bot", text: `${botName} wrote`, wrote, when, seq: item.seq },
    },
  ];
}

interface PastMoment {
  readonly at: number;
  readonly moment: TaskMoment;
}

function attemptMoments(
  { agentRequests, revisions }: LocalTask,
  attempt: TaskAttempt,
  place: number,
  { agent: driver, botName, now }: LocalTaskRowContext & { readonly botName: string },
): readonly PastMoment[] {
  const agent = agentOf(attempt, driver);
  const name = agentLabel(agent);
  const moment = (
    what: string,
    at: number | undefined,
    by: TaskMomentBy,
    text: string,
    said?: string,
  ): readonly PastMoment[] =>
    at === undefined
      ? []
      : [
          {
            at,
            moment: {
              key: `${attempt.id}:${what}`,
              by,
              text,
              ...(said && { said }),
              when: formatBotRelativeTime(at, now),
            },
          },
        ];

  const revision = revisions.find(({ attemptId }) => attemptId === attempt.id);
  const began = {
    dispatched: () => moment("began", attempt.createdAt, "bot", `${botName} gave it to ${name}`),
    lent: () => moment("began", attempt.createdAt, "you", "You lent the terminal of its agent"),
    sent_back: () =>
      moment("began", attempt.createdAt, "bot", `${botName} asked ${name} to go on with it`),
    // The answer to the result before says it.
    changes_requested: () =>
      place === 0 ? moment("began", attempt.createdAt, "you", "You asked for changes") : [],
    restarted: () => moment("began", attempt.createdAt, agent, `${name} started again`),
  }[attempt.origin]();
  const answered =
    revision?.review === "accepted"
      ? "You accepted it"
      : revision?.review === "changes_requested"
        ? "You asked for changes"
        : undefined;
  const delegated = agentRequests.filter(
    ({ answeredByBot, attemptId }) => answeredByBot && attemptId === attempt.id,
  );
  const lastAnswered = delegated.at(-1);
  const answers: readonly PastMoment[] = lastAnswered
    ? [
        {
          at: lastAnswered.answeredAt ?? lastAnswered.askedAt,
          moment: {
            key: `${attempt.id}:answers`,
            by: "bot",
            text:
              delegated.length === 1
                ? `${botName} answered a request`
                : `${botName} answered ${String(delegated.length)} requests`,
            answersOf: attempt.id,
            when: formatBotRelativeTime(lastAnswered.answeredAt ?? lastAnswered.askedAt, now),
          },
        },
      ]
    : [];
  return [
    ...began,
    ...answers,
    ...(revision
      ? moment(
          "result",
          revision.presentedAt,
          agent,
          `${name} brought a result`,
          revision.summary.trim(),
        )
      : moment("ended", attempt.endedAt, agent, ending(attempt, name), attempt.endingNote?.trim())),
    ...(answered ? moment("answer", revision?.answeredAt, "you", answered) : []),
  ];
}

function ending({ state, failure }: TaskAttempt, name: string): string {
  if (state === "delivered") return `${name} brought a result`;
  if (state === "canceled") return `${name} was stopped`;
  switch (failure ?? "gave_up") {
    case "no_directory":
      return "The Worktree could not be made";
    case "not_started":
      return `${name} could not start`;
    case "terminal_gone":
      return "Its terminal closed before it was done";
    case "gave_up":
      return `${name} could not finish it`;
  }
}
