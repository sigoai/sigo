import type {
  InboxTargetVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  TerminalTargetVm,
} from "sigo-native";

import { sameTerminal } from "../shell/terminal-ref.ts";
import { entryNeedsYou } from "../sidebar/sidebar-row.ts";
import { toUnixMs } from "../sidebar/spaces-model.ts";
import { resolveAgentMark } from "../ui/index.ts";
import { approvalKey, inboxTargetKey, sameDestination } from "./inbox-target.ts";
import { isPending } from "./operation-approval.ts";

/** An agent that waits for the person: with a question, an error, or an operation to approve. */
export interface WaitingAgent {
  readonly key: string;
  readonly target: InboxTargetVm;
  readonly name: string;
  readonly since: number;
  /** Its place can be opened: not on a Computer out of reach, and not without a terminal. */
  readonly canOpen: boolean;
}

/** An agent waits for the person, or somebody who mentioned them in a Workspace. */
export function anyoneWaits(
  inbox: SidebarInboxSliceVm | undefined,
  bots: SidebarBotsSliceVm | undefined,
): boolean {
  return countNeedsYou(inbox) > 0 || Boolean(bots?.mentionWaiting);
}

/** How many things wait for the person. The native projection counts them, for every surface. */
export function countNeedsYou(inbox: SidebarInboxSliceVm | undefined): number {
  return inbox?.needsYouCount ?? 0;
}

/** Who waits for the person, longest wait first. An agent is in it once. */
export function waitingAgents(inbox: SidebarInboxSliceVm | undefined): readonly WaitingAgent[] {
  if (!inbox) return [];
  const asking = inbox.entries.filter(entryNeedsYou).map(({ target, title, agent, since }) => ({
    key: inboxTargetKey(target),
    target,
    name: title || resolveAgentMark(agent).label,
    since: toUnixMs(since),
    canOpen: true,
  }));
  const approving = inbox.approvals.filter(isPending).map((approval) => {
    const { environmentId, coreId, terminalId } = approval;
    const target = { kind: "terminal", environmentId, coreId, terminalId } as const;
    const key = approvalKey(approval);
    const asker = inbox.entries.find((entry) => inboxTargetKey(entry.target) === key);
    return {
      key,
      target,
      name: asker?.title || resolveAgentMark(approval.agent).label,
      since: toUnixMs(approval.createdAt),
      canOpen: !approval.computerOffline && terminalId !== "",
    };
  });
  // A question comes before an approval of the same agent, so it gives the name and the time.
  const seen = new Set<string>();
  return [...asking, ...approving.toSorted((a, b) => a.since - b.since)]
    .filter(({ key }) => {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .toSorted((a, b) => a.since - b.since);
}

/** The route of a Local Task's card. Matches `local_task_route` in `sigo-shell-client`. */
function cardRoute(target: Exclude<InboxTargetVm, { kind: "terminal" }>): string {
  const [bot, env, task] = [target.botId, target.environmentId, target.taskId].map((id) =>
    encodeURIComponent(id),
  );
  return `/?bot=${bot}&env=${env}&task=${task}`;
}

/** Tells whether the main area shows a target: the terminal in it, a Task's card, or the Bot of its page. */
export function inFront(
  terminal: TerminalTargetVm | null,
  route: string,
  bots?: SidebarBotsSliceVm,
): (target: InboxTargetVm) => boolean {
  const bot = [...(bots?.activeBots ?? []), ...(bots?.pausedBots ?? [])].find(
    (one) => one.route === route,
  );
  return (target) => {
    if (target.kind === "terminal") return sameTerminal(terminal, target);
    if (target.kind === "localTask") return cardRoute(target) === route;
    return target.botId === bot?.botId && target.environmentId === bot.environmentId;
  };
}

/**
 * Who waits after the place in front, round and round. The questions of one Bot are one stop, so they
 * never hold the round in place, and one that cannot be opened is none.
 */
export function nextWaiting(
  inbox: SidebarInboxSliceVm | undefined,
  isHere: (target: InboxTargetVm) => boolean,
): WaitingAgent | undefined {
  const stops: WaitingAgent[] = [];
  for (const agent of waitingAgents(inbox)) {
    if (!agent.canOpen || stops.some((stop) => sameDestination(stop.target, agent.target)))
      continue;
    stops.push(agent);
  }
  const here = stops.findIndex((stop) => isHere(stop.target));
  const next = stops[(here + 1) % stops.length];
  return next && !isHere(next.target) ? next : undefined;
}
