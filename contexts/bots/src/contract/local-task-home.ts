// What Bot home lists: the Local Tasks of one Bot, and the results that they brought.
import { formatBotRelativeTime } from "./bot-helpers.ts";
import type { CapturedChanges, DeliveryPreview } from "./delivery-evidence.ts";
import type { LocalTask, OpenTaskDecision } from "./local-tasks.ts";

/** One result, by what `View all changes` needs to open it. */
export interface LocalTaskResultRow {
  readonly taskId: string;
  readonly attemptId: string;
  readonly revision: number;
  readonly title: string;
  readonly presentedAt: number;
  /** Set when Sigo captured the changed files. */
  readonly captured?: CapturedChanges;
  readonly preview?: DeliveryPreview;
}

export interface LocalTaskHomeRow {
  readonly id: string;
  readonly title: string;
  /** What there is to say about it now, and since when. */
  readonly note?: string;
}

export interface LocalTaskHome {
  readonly needsYou: readonly LocalTaskHomeRow[];
  readonly working: readonly LocalTaskHomeRow[];
  readonly nobodyWorking: readonly LocalTaskHomeRow[];
  /** The last finished first. */
  readonly done: readonly LocalTaskHomeRow[];
  /** The newest result of each Task that was not given up, the newest first. */
  readonly results: readonly LocalTaskResultRow[];
}

const NEEDS_YOU_FOR: Record<OpenTaskDecision["kind"], string> = {
  review: "to review",
  guardrail: "asks first",
  question: "has a question",
  failure: "failed",
};

/** A canceled Task is in none of the lists. */
export function localTaskHome(tasks: readonly LocalTask[], now: number): LocalTaskHome {
  const inState = (state: LocalTask["state"]) => tasks.filter((task) => task.state === state);
  const rows = (listed: readonly LocalTask[], note: (task: LocalTask, now: number) => string) =>
    listed.map((task) => ({ id: task.id, title: task.title, note: note(task, now) }));
  return {
    needsYou: rows(inState("needs_you"), needsYouNote),
    working: rows(inState("working"), workingNote),
    nobodyWorking: inState("nobody_working").map(({ id, title }) => ({ id, title })),
    done: rows(
      inState("done").toSorted((a, b) => (acceptedAt(b) ?? 0) - (acceptedAt(a) ?? 0)),
      (task) => since("accepted", acceptedAt(task), now),
    ),
    results: tasks
      .filter(({ state }) => state !== "canceled")
      .flatMap(resultOf)
      .toSorted((a, b) => b.presentedAt - a.presentedAt),
  };
}

function since(words: string, at: number | undefined, now: number): string {
  return at === undefined ? words : `${words} \u00b7 ${formatBotRelativeTime(at, now)}`;
}

function needsYouNote(task: LocalTask, now: number): string {
  const open = task.openDecisions[0];
  if (!open) return "needs you";
  return since(NEEDS_YOU_FOR[open.kind], waitsSince(task, open), now);
}

function waitsSince(task: LocalTask, open: OpenTaskDecision): number | undefined {
  switch (open.kind) {
    case "review":
      return task.revisions.find(({ number }) => number === open.revision)?.presentedAt;
    case "failure":
      return task.attempts.find(({ id }) => id === open.attemptId)?.endedAt;
    case "question":
    case "guardrail":
      return task.agentRequests.find(({ id }) => id === open.requestId)?.askedAt;
  }
}

function workingNote({ attempts }: LocalTask, now: number): string {
  const attempt = attempts.at(-1);
  if (attempt?.state === "queued") return "waits for this computer";
  if (attempt?.state === "waiting_for_limit") return "waits for the agent's limit";
  return since("working", attempt?.startedAt, now);
}

function acceptedAt({ acceptedRevision, revisions }: LocalTask): number | undefined {
  return revisions.find(({ number }) => number === acceptedRevision)?.answeredAt;
}

function resultOf(task: LocalTask): readonly LocalTaskResultRow[] {
  const revision = task.revisions.findLast(
    ({ review }) => review === "open" || review === "accepted",
  );
  if (!revision) return [];
  const evidence = task.attempts.find(({ id }) => id === revision.attemptId)?.evidence;
  return [
    {
      taskId: task.id,
      attemptId: revision.attemptId,
      revision: revision.number,
      title: task.title,
      presentedAt: revision.presentedAt,
      ...(evidence?.changes.kind === "captured" && { captured: evidence.changes }),
      ...(evidence?.preview && { preview: evidence.preview }),
    },
  ];
}
