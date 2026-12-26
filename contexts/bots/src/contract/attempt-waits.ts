import type { LocalTask } from "./local-tasks.ts";

/** Why the agent on a Task does not work now, although nobody has to decide anything. */
export interface AttemptWait {
  readonly key: string;
  readonly taskTitle: string;
  /** The Execution state, in the words of the glossary. */
  readonly state: "Queued" | "Waiting for agent limit";
  readonly until: string;
}

function clockTime(at: number, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return new Date(at).toLocaleString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    ...(!sameDay && { month: "short", day: "numeric" }),
  });
}

/** Oldest Task first, as the conversation reads. */
export function attemptWaits(tasks: readonly LocalTask[], now: number): readonly AttemptWait[] {
  return tasks.toReversed().flatMap((task): readonly AttemptWait[] => {
    const attempt = task.attempts.at(-1);
    const wait = { key: `${task.id}:${attempt?.id}`, taskTitle: task.title };
    if (attempt?.state === "queued")
      return [{ ...wait, state: "Queued", until: "Starts when another agent is finished" }];
    if (attempt?.state === "waiting_for_limit")
      return [
        {
          ...wait,
          state: "Waiting for agent limit",
          until:
            attempt.limitResetsAt === undefined
              ? "Goes on when the limit resets"
              : `Goes on at ${clockTime(attempt.limitResetsAt, now)}`,
        },
      ];
    return [];
  });
}
