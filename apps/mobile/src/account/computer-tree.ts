import {
  computerSpaces,
  machineStatusText,
  type ComputerSpace,
  type LayoutView,
} from "@sigo/layout/client";
import { paneTerminals } from "@sigo/layout/contract";
import {
  arrangeInbox,
  type InboxEntry,
  type InboxGroup,
  type TerminalDirectory,
  type TerminalReference,
} from "@sigo/terminals/contract";

import type { TerminalPlace } from "../terminal-link.ts";
import type { AgentMarkState } from "../ui/index.ts";
import { compactElapsed } from "./pane-geometry.ts";
import { layoutSpace, terminalLabel, terminalPlaceOf, unplacedTerminals } from "./space-views.ts";

// The Spaces of one computer (board IOSSpaces, decisions 0201 and 0202): a Space is a row, and a worktree is indented
// under its Space. The phone says how many agents wait or work inside; the iPad sidebar opens a Space in place and shows
// its agents. Terminals that report nothing are on the page of the Space only.

/** One agent under its Space. */
export interface TreeAgent {
  readonly key: string;
  readonly reference: TerminalReference;
  readonly name: string;
  readonly agent: string | null;
  /** What it said last; undefined while it has said nothing. */
  readonly line: string | undefined;
  readonly mark: AgentMarkState | undefined;
  /** How long it has been done or idle. */
  readonly time: string;
  /** It needs you, or it is done and was not opened yet. */
  readonly strong: boolean;
  readonly place: TerminalPlace;
}

export interface TreeSpace {
  readonly key: string;
  readonly space: ComputerSpace;
  readonly worktree: boolean;
  readonly agents: readonly TreeAgent[];
}

/** The Spaces of this computer, or of one Remote machine it reaches. */
export interface TreeGroup {
  readonly key: string;
  readonly machine: { readonly name: string; readonly note: string } | undefined;
  readonly spaces: readonly TreeSpace[];
}

export interface ComputerTree {
  readonly groups: readonly TreeGroup[];
  /** Agents and terminals that no tab of a Space shows. */
  readonly outside: readonly TreeAgent[];
}

export interface ComputerTreeSource {
  readonly directory: TerminalDirectory;
  readonly layouts: readonly (LayoutView | undefined)[];
  readonly failedCoreIds: ReadonlySet<string>;
  readonly entries: readonly InboxEntry[];
  /** The computer cannot be reached: nothing on it needs you or works, as far as the phone knows. */
  readonly off: boolean;
  readonly now: number;
}

/** What a folded Space hides: something that needs you first, else something at work. */
export function foldedMark(agents: readonly TreeAgent[]): AgentMarkState | undefined {
  if (agents.some(({ mark }) => mark === "needs")) return "needs";
  return agents.some(({ mark }) => mark === "working") ? "working" : undefined;
}

export interface Inside {
  readonly mark: AgentMarkState;
  readonly count: number;
}

/** How many agents need you; when none does, how many work. */
export function insideOf(agents: readonly TreeAgent[]): Inside | undefined {
  const mark = foldedMark(agents);
  return mark && { mark, count: agents.filter((agent) => agent.mark === mark).length };
}

export function insideWords({ mark, count }: Inside): string {
  if (mark === "working") return `${count} working`;
  return count === 1 ? "1 needs you" : `${count} need you`;
}

export function spaceKeyOf(
  environmentId: string,
  space: Pick<ComputerSpace, "coreId" | "spaceId">,
): string {
  return JSON.stringify([environmentId, space.coreId, space.spaceId]);
}

function markOf(group: InboxGroup): AgentMarkState | undefined {
  if (group === "attention") return "needs";
  return group === "active" ? "working" : undefined;
}

export const agentKey = ({ environmentId, coreId, terminalId }: TerminalReference) =>
  JSON.stringify([environmentId, coreId, terminalId]);

/** An agent with the state of its row: a helper that needs you makes its agent need you. */
export interface Reported {
  readonly entry: InboxEntry;
  readonly group: InboxGroup;
}

/** The agents that have a row of their own, by `agentKey`. A helper is part of what its agent does. */
export function reportedAgents(entries: readonly InboxEntry[]): ReadonlyMap<string, Reported> {
  return new Map(
    arrangeInbox(entries).flatMap(({ group, rows }) =>
      rows.map(({ entry }): [string, Reported] => [agentKey(entry.reference), { entry, group }]),
    ),
  );
}

export function treeAgent(
  { entry, group }: Reported,
  { directory, off, now }: Pick<ComputerTreeSource, "directory" | "off" | "now">,
): TreeAgent {
  const mark = off ? undefined : markOf(group);
  return {
    key: agentKey(entry.reference),
    reference: entry.reference,
    name: entry.title,
    agent: entry.agent,
    line: entry.message?.trim() || undefined,
    mark,
    time: off || mark ? "" : compactElapsed(entry.since, now),
    strong: !off && (mark === "needs" || (group === "done" && !entry.mark.read)),
    place: terminalPlaceOf({ cwd: entry.cwd }, directory.name),
  };
}

function machineNote(
  core: TerminalDirectory["cores"][number],
  failedCoreIds: ReadonlySet<string>,
): string {
  const { machine } = core;
  if (!machine) return "";
  if (machine.state !== "connected") return machineStatusText(machine);
  return failedCoreIds.has(core.coreId) ? "Reconnecting…" : "";
}

export function computerTree(source: ComputerTreeSource): ComputerTree {
  const { directory, layouts, failedCoreIds } = source;
  const reported = reportedAgents(source.entries);
  const { environmentId } = directory;
  const layoutOf = new Map(directory.cores.map(({ coreId }, index) => [coreId, layouts[index]]));
  const agentsOf = (space: ComputerSpace) => {
    const placed = layoutSpace(layoutOf.get(space.coreId), space.spaceId);
    // The order of the tabs, so a row never moves when a state changes.
    return (placed ? paneTerminals(placed) : []).flatMap((terminalId) => {
      const agent = reported.get(agentKey({ environmentId, coreId: space.coreId, terminalId }));
      return agent ? [treeAgent(agent, source)] : [];
    });
  };
  const spaces = computerSpaces(directory.cores, layouts).map((space): TreeSpace => ({
    key: spaceKeyOf(environmentId, space),
    space,
    worktree: space.nested,
    agents: agentsOf(space),
  }));
  const local = spaces.filter(({ space }) => !space.machine);
  const machines = directory.cores.flatMap((core): TreeGroup[] =>
    core.machine
      ? [
          {
            key: core.coreId,
            machine: { name: core.machine.name, note: machineNote(core, failedCoreIds) },
            spaces: spaces.filter(({ space }) => space.coreId === core.coreId),
          },
        ]
      : [],
  );
  return {
    groups: [
      ...(local.length > 0 ? [{ key: "local", machine: undefined, spaces: local }] : []),
      ...machines,
    ],
    outside: unplacedTerminals(directory, layouts).map(({ coreId, terminal }) => {
      const reference = { environmentId, coreId, terminalId: terminal.terminalId };
      const agent = reported.get(agentKey(reference));
      if (agent) return treeAgent(agent, source);
      return {
        key: agentKey(reference),
        reference,
        name: terminalLabel(terminal),
        agent: null,
        line: undefined,
        mark: undefined,
        time: "",
        strong: false,
        place: terminalPlaceOf(terminal, directory.name),
      };
    }),
  };
}
