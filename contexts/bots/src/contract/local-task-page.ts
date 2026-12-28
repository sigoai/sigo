// The page of one Task: what it is, when it is done, and what happened from now back to the start (decision 0225).
import { formatBotRelativeTime } from "./bot-helpers.ts";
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
  /** Words of an agent or a program. Untrusted, never Markdown. */
  readonly said?: string;
  /** Unset for what is true now. */
  readonly when?: string;
  readonly sign?: "needs" | "working";
}

export interface LocalTaskPage {
  readonly title: string;
  readonly about: string;
  readonly checks: readonly { readonly text: string; readonly met: boolean }[];
  /** Such as `2 of 3`. Unset while there is no result to check. */
  readonly checked?: string;
  /** From now back to the start. */
  readonly moments: readonly TaskMoment[];
  /** Where its agent works. It may be gone; the terminal list of its core says so. */
  readonly terminal?: CoreTerminalRef;
  readonly result?: LocalTaskResultRow;
}

export function localTaskPage(
  task: LocalTask,
  context: LocalTaskRowContext & { readonly botName: string },
): LocalTaskPage {
  const { line, sign } = localTaskRow(task, context);
  const last = task.attempts.at(-1);
  const revision = task.revisions.at(-1);
  const items = revision && checklistItems(task, revision);
  const checks = items
    ? items.map(({ text, verdict }) => ({ text, met: verdict === "met" }))
    : task.checklist.map((text) => ({ text, met: false }));
  const over = task.state === "done" || task.state === "canceled";
  const terminal = over ? undefined : (last?.lentTerminal ?? last?.botTerminal);
  const result = localTaskResult(task);
  const past = task.attempts
    .flatMap((attempt, place) => attemptMoments(task, attempt, place, context))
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
    ...(result && { result }),
  };
}

interface PastMoment {
  readonly at: number;
  readonly moment: TaskMoment;
}

function attemptMoments(
  { revisions }: LocalTask,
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
  return [
    ...began,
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
