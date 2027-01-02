import type { EnvironmentProjectionStatus } from "@sigo/environment/client";
import { machineStatusText } from "@sigo/layout/client";
import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";

import type { PlacedSpace } from "../../environment/use-computer-places.ts";

// What the rows of the Spaces section say (DeskShell board, rules M3 and M4). Pure, so the words are
// tested without a computer.

type Core = TerminalDirectory["cores"][number];

/** One word at the right of a computer that cannot simply be used, or undefined. */
export function computerNote({
  online,
  status,
  notApproved,
}: {
  /** What the account's list says. */
  readonly online: boolean;
  /** What this browser's own connection says. */
  readonly status: EnvironmentProjectionStatus;
  readonly notApproved?: boolean;
}): string | undefined {
  if (status === "refused") return "No access";
  if (status === "disconnected") return "Signed out";
  if (!online) return "Offline";
  if (status === "approval") return "Waiting for approval";
  return notApproved ? "Not approved" : undefined;
}

/** The state of a remote machine, while it is not simply connected. */
export function machineNote(machine: NonNullable<PlacedSpace["machine"]>): string | undefined {
  return machine.state === "connected" ? undefined : machineStatusText(machine);
}

const DEFAULT_BRANCHES = new Set(["main", "master"]);

export function spaceRowText(space: Omit<PlacedSpace, "terminals">): {
  readonly label: string;
  readonly note: string;
  readonly title: string;
} {
  const { branch, behind } = space;
  const place = space.machine?.name ?? space.core;
  if (space.nested) {
    // One label: the branch when it says the same as the folder, otherwise the folder.
    const label = branch.split("/").at(-1) === space.name ? branch : space.name;
    return {
      label,
      note: "",
      title: [label, branch !== label && branch].filter(Boolean).join(", "),
    };
  }
  return {
    label: space.name,
    note: [!DEFAULT_BRANCHES.has(branch) && branch, behind && `↓${behind}`]
      .filter(Boolean)
      .join(" "),
    title: [space.name, place, branch, behind && `${behind} behind`].filter(Boolean).join(", "),
  };
}

export interface SpaceTerminal {
  readonly terminalId: string;
  readonly label: string;
  /** The agent that runs in it, or null for a plain terminal. */
  readonly agent: string | null;
}

function agentOf(terminal: Core["terminals"][number] | undefined): string | null {
  return terminal?.program?.agent ? terminal.program.key : null;
}

/**
 * The running terminals of a core, or of one of its Spaces in the order of its tabs and panes. A
 * Scratch terminal is in no list (decision 0113).
 */
export function spaceTerminals(
  space: Pick<PlacedSpace, "terminals"> | undefined,
  core: Core,
): SpaceTerminal[] {
  const live = new Map(
    core.terminals
      .filter(({ state, scratch }) => state === "live" && !scratch)
      .map((terminal) => [terminal.terminalId, terminal]),
  );
  return [...(space?.terminals ?? live.keys())]
    .filter((terminalId) => live.has(terminalId))
    .map((terminalId) => ({
      terminalId,
      label: tabLabel({ panes: [terminalId] }, core.terminals),
      agent: agentOf(live.get(terminalId)),
    }));
}
