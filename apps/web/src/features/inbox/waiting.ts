import { APPROVAL_LIFETIME_MS, type PendingApproval } from "@sigo/access/contract";
import type { AccountOwnerAsk } from "@sigo/bots/headless";
import type { InboxEntry, OperationApproval } from "@sigo/terminals/contract";
import type { WorkspaceInboxItem, WorkspaceInboxMention } from "@sigo/workspaces/contract";

// Everything that waits for the person, in one ordered list (decision 0227). The number of a Place is how many of
// its things are in the list, and `Next that needs you` goes through the list, so the two never disagree. Desktop
// has the same rules in Rust; both pass `packages/golden-vectors/vectors/inbox/waiting.json`.

export type Place = "bots" | "terminals" | "workspaces";

export type WaitingThing = {
  /** Names it in the whole account. The kind comes first. */
  readonly key: string;
  readonly since: number;
} & (
  | { readonly kind: "bot_question" | "bot_review"; readonly ask: AccountOwnerAsk }
  | { readonly kind: "agent"; readonly entry: InboxEntry }
  | {
      readonly kind: "device";
      readonly environmentId: string;
      readonly request: PendingApproval;
    }
  | { readonly kind: "operation"; readonly approval: OperationApproval }
  | { readonly kind: "workspace_request"; readonly item: WorkspaceInboxItem }
  | { readonly kind: "mention"; readonly mention: WorkspaceInboxMention }
);

const PLACE_OF = {
  bot_question: "bots",
  bot_review: "bots",
  agent: "terminals",
  device: "terminals",
  operation: "terminals",
  workspace_request: "workspaces",
  mention: "workspaces",
} as const satisfies Record<WaitingThing["kind"], Place>;

/** What waits in each part of the account. A computer that does not answer has nothing in any of them. */
export interface WaitingSources {
  /** Agents that need the person, without snoozed ones. */
  readonly agents: readonly InboxEntry[];
  readonly approvals: readonly OperationApproval[];
  readonly devices: readonly {
    readonly environmentId: string;
    readonly requests: readonly PendingApproval[];
  }[];
  readonly asks: readonly AccountOwnerAsk[];
  readonly requests: readonly WorkspaceInboxItem[];
  /** Unread ones only, one for each Task. */
  readonly mentions: readonly WorkspaceInboxMention[];
}

const keyOf = (kind: WaitingThing["kind"], ...parts: readonly string[]) =>
  [kind, ...parts].join("/");

function ofAsk(ask: AccountOwnerAsk): WaitingThing {
  const { environmentId, botId, task, id, since } = ask;
  const kind = task?.waitsFor === "review" ? "bot_review" : "bot_question";
  const parts = [environmentId, botId, ...(task ? [task.id] : []), ...(id ? [id] : [])];
  return { kind, key: keyOf(kind, ...parts), since, ask };
}

function ofAgent(entry: InboxEntry): WaitingThing {
  const { environmentId, coreId, terminalId } = entry.reference;
  return {
    kind: "agent",
    key: keyOf("agent", environmentId, coreId, terminalId),
    since: entry.since ?? entry.createdAt ?? 0,
    entry,
  };
}

function byWait(a: WaitingThing, b: Pick<WaitingThing, "since" | "key">): number {
  if (a.since !== b.since) return a.since - b.since;
  if (a.key === b.key) return 0;
  return a.key < b.key ? -1 : 1;
}

/** The one list, the longest wait first. */
export function waitingThings(sources: WaitingSources, now: number): readonly WaitingThing[] {
  const { agents, approvals, devices, asks, requests, mentions } = sources;
  const things: readonly WaitingThing[] = [
    ...asks.map(ofAsk),
    ...agents.map(ofAgent),
    ...devices.flatMap(({ environmentId, requests: waiting }) =>
      waiting
        .filter(({ expiresAt }) => expiresAt > now)
        .map((request) => ({
          kind: "device" as const,
          key: keyOf("device", environmentId, request.deviceId),
          since: request.expiresAt - APPROVAL_LIFETIME_MS,
          environmentId,
          request,
        })),
    ),
    ...approvals
      .filter(({ state }) => state === "pending")
      .map((approval) => ({
        kind: "operation" as const,
        key: keyOf("operation", approval.terminal.environmentId, approval.id),
        since: approval.createdAt,
        approval,
      })),
    ...requests.map((item) => ({
      kind: "workspace_request" as const,
      key: keyOf("workspace_request", item.workspace.id, item.id),
      since: item.createdAt,
      item,
    })),
    ...mentions.map((mention) => ({
      kind: "mention" as const,
      key: keyOf("mention", mention.workspace.id, mention.taskKey),
      since: mention.since,
      mention,
    })),
  ];
  return things.toSorted(byWait);
}

/** The number of each Place. */
export function placeCounts(things: readonly WaitingThing[]): Readonly<Record<Place, number>> {
  const counts = { bots: 0, terminals: 0, workspaces: 0 };
  for (const { kind } of things) counts[PLACE_OF[kind]] += 1;
  return counts;
}

/**
 * The one after `last`, round and round. It works by the place in the order, so it goes on from the same point
 * when the last one was settled meanwhile.
 */
export function nextWaiting(
  things: readonly WaitingThing[],
  last: Pick<WaitingThing, "since" | "key"> | undefined,
): WaitingThing | undefined {
  return (last && things.find((thing) => byWait(thing, last) > 0)) ?? things[0];
}

/** Where a thing is answered: the table in `docs/design/rules/answering.md`. */
export type WaitingAnswerPlace = "terminal" | "approval" | "bot_chat" | "card" | "request" | "task";

export function answerPlace(thing: WaitingThing): WaitingAnswerPlace {
  switch (thing.kind) {
    case "agent":
      return "terminal";
    case "device":
    case "operation":
      return "approval";
    case "workspace_request":
      return "request";
    case "mention":
      return "task";
    case "bot_review":
      return "card";
    case "bot_question": {
      // What was said before is part of an answer to an agent, so that one is in the conversation (decision 0208).
      const wait = thing.ask.task?.waitsFor;
      return wait === "failure" || wait === "kept_worktree" ? "card" : "bot_chat";
    }
  }
}
