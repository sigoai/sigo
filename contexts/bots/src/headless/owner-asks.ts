// Everything that the Bots of a computer ask their owner, one entry for each thing (decision 0227).
import type {
  BotDecisionCardView,
  LocalTask,
  LocalTaskInboxEntry,
  LocalTaskWait,
  OpenTaskDecision,
} from "../contract.ts";
import { waitingAsks } from "./bot-asks.ts";

/** One question or one Review of a Bot. */
export interface OwnerAsk {
  /** Empty when the computer owner supervises the Task. */
  readonly botId: string;
  readonly since: number;
  /** What it asks, in one line. An agent may have written it, so it is only ever shown as text. */
  readonly text: string;
  /** The card, or its name within the Task. Unset while the computer has not said which one of the Task it is. */
  readonly id?: string | undefined;
  /** Unset for what the Bot itself asks in its conversation. */
  readonly task?: { readonly id: string; readonly waitsFor: LocalTaskWait } | undefined;
}

/** What a Bot itself asks, without what it only offers: no work waits for that. */
export function cardAsks(
  cards: readonly BotDecisionCardView[],
  answering: boolean,
): readonly OwnerAsk[] {
  return waitingAsks(cards, [], { answering }).flatMap((ask) =>
    ask.from === "bot" && ask.card.kind !== "setting"
      ? [{ botId: ask.card.botId, since: ask.since, text: ask.card.payload.title, id: ask.key }]
      : [],
  );
}

/** What `?decision=` calls it in the address of the conversation. */
export function askDecision({ id, task }: OwnerAsk): string | undefined {
  return id && task ? `task:${task.id}:${id}` : id;
}

/**
 * What one waiting Task asks. The entry of the Inbox names the first thing only and is there at once; `task`
 * tells them apart once it was read.
 */
export function taskAsks(
  entry: LocalTaskInboxEntry,
  task: LocalTask | undefined,
): readonly OwnerAsk[] {
  const { taskId, botId, title, waitsFor, since } = entry;
  const asks = (task?.openDecisions ?? []).flatMap((decision): OwnerAsk[] => {
    const asked = task && askedWhere(task, decision);
    // What an agent asks in a Lent terminal is on the row of that terminal.
    if (!asked || asked.lent) return [];
    return [
      {
        botId,
        since: asked.since,
        text: asked.text || taskLine(decision.kind, title),
        id: asked.id,
        task: { id: taskId, waitsFor: decision.kind },
      },
    ];
  });
  if (asks.length > 0) return asks;
  return [
    {
      botId,
      since,
      text: taskLine(waitsFor, title),
      ...(waitsFor === "kept_worktree" && { id: "worktree" }),
      task: { id: taskId, waitsFor },
    },
  ];
}

function taskLine(waitsFor: LocalTaskWait, title: string): string {
  if (waitsFor === "review") return `Review: ${title}`;
  return waitsFor === "failure" ? `Failed: ${title}` : title;
}

function askedWhere(
  { attempts, revisions, agentRequests }: LocalTask,
  decision: OpenTaskDecision,
):
  | {
      readonly id: string;
      readonly since: number;
      readonly lent: boolean;
      /** The words of an agent, when it is one that asks. */
      readonly text?: string | undefined;
    }
  | undefined {
  if (decision.kind === "review") {
    const revision = revisions.find(({ number }) => number === decision.revision);
    return revision && { id: `r${revision.number}`, since: revision.presentedAt, lent: false };
  }
  if (decision.kind === "failure") {
    const attempt = attempts.find(({ id }) => id === decision.attemptId);
    const since = attempt && (attempt.endedAt ?? attempt.createdAt);
    return since === undefined
      ? undefined
      : { id: `failure:${decision.attemptId}`, since, lent: false };
  }
  const request = agentRequests.find(({ id }) => id === decision.requestId);
  if (!request) return undefined;
  const attempt = attempts.find(({ id }) => id === request.attemptId);
  return {
    id: `request:${request.id}`,
    since: request.askedAt,
    text: request.questions[0]?.text || request.about,
    lent: attempt?.lentTerminal !== undefined,
  };
}
