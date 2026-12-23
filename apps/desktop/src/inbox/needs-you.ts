import type { InboxEntrySliceVm, SidebarInboxSliceVm } from "sigo-native";

import { entryNeedsYou } from "../sidebar/sidebar-row.ts";
import { resolveAgentMark } from "../ui/index.ts";

/** An agent that waits for the person: with a question, an error, or an operation to approve. */
export interface WaitingAgent {
  readonly coreId: string;
  readonly terminalId: string;
  readonly name: string;
  readonly since: number;
}

/** The core gives some times in seconds and others in milliseconds. */
function milliseconds(time: number): number {
  return time < 10_000_000_000 ? time * 1000 : time;
}

type TerminalRef = Pick<InboxEntrySliceVm, "coreId" | "terminalId">;

const same = (a: TerminalRef) => (b: TerminalRef) =>
  a.coreId === b.coreId && a.terminalId === b.terminalId;

/** Who waits for the person, longest wait first. An agent is in it once. */
export function waitingAgents(inbox: SidebarInboxSliceVm | undefined): readonly WaitingAgent[] {
  if (!inbox) return [];
  const asking = inbox.entries.filter(entryNeedsYou);
  const approving = inbox.approvals
    .filter((approval) => approval.state === "pending" && !asking.some(same(approval)))
    .map((approval) => {
      const { coreId, terminalId } = approval;
      const asker = inbox.entries.find(same(approval));
      const name = asker?.title || resolveAgentMark(approval.agent).label;
      return { coreId, terminalId, name, since: milliseconds(approval.createdAt) };
    });
  return [
    ...asking.map(({ coreId, terminalId, title, agent, since }) => ({
      coreId,
      terminalId,
      name: title || resolveAgentMark(agent).label,
      since: milliseconds(since),
    })),
    ...approving,
  ]
    .toSorted((a, b) => a.since - b.since)
    .filter((agent, index, all) => all.findIndex(same(agent)) === index);
}

/** Who waits after the agent of `terminalId`, round and round. */
export function nextWaiting(
  inbox: SidebarInboxSliceVm | undefined,
  terminalId: string,
): WaitingAgent | undefined {
  const all = waitingAgents(inbox);
  const after = all.findIndex((agent) => agent.terminalId === terminalId) + 1;
  return [...all.slice(after), ...all.slice(0, after)].find(
    (agent) => agent.terminalId !== terminalId,
  );
}
