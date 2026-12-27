import type { CoreTerminalRef, LocalTask, TaskAttempt } from "./local-tasks.ts";

/** Why the agent on a Task does not work now, although no decision is open. */
export interface AttemptWait {
  readonly key: string;
  readonly taskTitle: string;
  /** What it waits for: the Execution state in the words of the glossary, or what holds it up. */
  readonly state: string;
  /** What ends the wait. */
  readonly until: string;
  /** Where the owner can end it. */
  readonly terminal?: CoreTerminalRef;
}

function clockTime(at: number, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return new Date(at).toLocaleString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    ...(!sameDay && { month: "short", day: "numeric" }),
  });
}

const MESSAGE_WAITS: Readonly<
  Record<NonNullable<TaskAttempt["messageWaits"]>, Pick<AttemptWait, "state" | "until">>
> = {
  unsent_text: {
    state: "Your text is in the agent\u2019s message field",
    until: "Send or clear it, and the agent goes on",
  },
  field_not_readable: {
    state: "Sigo cannot read the agent\u2019s message field",
    until: "Open the terminal to see what it waits for",
  },
};

/** Undefined while nothing holds the Task up. The card of a loan has its own words for its field. */
export function attemptWait(
  { attempts, coreUnreachable, lent }: LocalTask,
  now: number,
): Pick<AttemptWait, "state" | "until" | "terminal"> | undefined {
  const attempt = attempts.at(-1);
  if (coreUnreachable)
    return { state: "Its terminal cannot be reached", until: "Goes on by itself when it can" };
  if (attempt?.messageWaits && !(lent?.inUse && lent.giving === "waits_for_field")) {
    const terminal = attempt.lentTerminal ?? attempt.botTerminal;
    return { ...MESSAGE_WAITS[attempt.messageWaits], ...(terminal && { terminal }) };
  }
  if (attempt?.state === "queued")
    return { state: "Queued", until: "Starts when another agent is finished" };
  if (attempt?.state === "waiting_for_limit")
    return {
      state: "Waiting for agent limit",
      until:
        attempt.limitResetsAt === undefined
          ? "Goes on when the limit resets"
          : `Goes on at ${clockTime(attempt.limitResetsAt, now)}`,
    };
  return undefined;
}

/** Oldest Task first, as the conversation reads. */
export function attemptWaits(tasks: readonly LocalTask[], now: number): readonly AttemptWait[] {
  return tasks.toReversed().flatMap((task) => {
    const wait = attemptWait(task, now);
    return wait
      ? [{ key: `${task.id}:${task.attempts.at(-1)?.id}`, taskTitle: task.title, ...wait }]
      : [];
  });
}
