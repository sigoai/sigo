import type { InboxTargetVm, SidebarInboxSliceVm } from "sigo-native";

import { entryNeedsYou } from "../sidebar/sidebar-row.ts";
import { toUnixMs } from "../sidebar/spaces-model.ts";
import { resolveAgentMark } from "../ui/index.ts";
import { approvalKey, inboxTargetKey } from "./inbox-target.ts";
import { isPending } from "./operation-approval.ts";

/** An agent that waits for the person: with a question, an error, or an operation to approve. */
export interface WaitingAgent {
  readonly key: string;
  readonly target: InboxTargetVm;
  readonly name: string;
  readonly since: number;
}

/**
 * Who waits for the person, longest wait first, for the state of the rows. An agent is in it once.
 * How many things wait, and which is next, comes from `SigoProjection.waiting`.
 */
export function waitingAgents(inbox: SidebarInboxSliceVm | undefined): readonly WaitingAgent[] {
  if (!inbox) return [];
  const asking = inbox.entries.filter(entryNeedsYou).map(({ target, title, agent, since }) => ({
    key: inboxTargetKey(target),
    target,
    name: title || resolveAgentMark(agent).label,
    since: toUnixMs(since),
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
