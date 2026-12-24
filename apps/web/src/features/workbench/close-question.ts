import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { getProtoInbox } from "@sigo/terminals/client";
import type { TerminalInbox } from "@sigo/terminals/contract";

const READ_MS = 3_000;

/** Titles of the agents that a close would end while they are busy. */
export interface BusyAgents {
  readonly working: readonly string[];
  readonly waiting: readonly string[];
}

export function busyAgents(
  { entries }: Pick<TerminalInbox, "entries">,
  coreId: string,
  terminals: readonly string[],
): BusyAgents {
  const titles = (...states: (string | null)[]) =>
    entries
      .filter(
        ({ reference, state }) =>
          reference.coreId === coreId &&
          terminals.includes(reference.terminalId) &&
          states.includes(state),
      )
      .map(({ title }) => title);
  return { working: titles("in_progress"), waiting: titles("needs_you", "error") };
}

const agents = (count: number) => `${count} ${count === 1 ? "agent" : "agents"}`;

/** What to ask before a close, or undefined when nothing in it is busy (decision 0184). */
export function closeQuestion({ working, waiting }: BusyAgents): string | undefined {
  const both = [...working, ...waiting];
  if (both.length === 0) return undefined;
  const only = both.length === 1 ? both[0] || "An agent" : undefined;
  const does = [
    working.length > 0 &&
      `${only ?? agents(working.length)} ${working.length === 1 ? "is" : "are"} still working`,
    waiting.length > 0 &&
      `${only ?? agents(waiting.length)} ${waiting.length === 1 ? "waits" : "wait"} for you`,
  ].filter(Boolean);
  return `${does.join(" and ")}. Closing ends ${only ? "it" : "them"}.`;
}

/** Asks the computer what the agents in these terminals do now. */
export async function askBeforeClosing(
  rpc: DaemonRpcClient,
  coreId: string,
  terminals: readonly string[],
): Promise<string | undefined> {
  if (terminals.length === 0) return undefined;
  try {
    const inbox = await getProtoInbox(rpc, AbortSignal.timeout(READ_MS));
    return closeQuestion(busyAgents(inbox, coreId, terminals));
  } catch {
    // Not knowing is no reason to end an agent at work.
    return terminals.length === 1
      ? "Its agent may still be working. Closing ends it."
      : "Its agents may still be working. Closing ends them.";
  }
}
