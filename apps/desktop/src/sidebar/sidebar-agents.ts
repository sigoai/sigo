import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  SidebarInboxSliceVm,
  WaitingSliceVm,
} from "sigo-native";

import { approvalKey, inboxTargetKey, requestKey } from "../inbox/inbox-target.ts";
import { waitingAgents } from "../inbox/needs-you.ts";
import { isPending } from "../inbox/operation-approval.ts";
import { deviceIcon } from "../settings/owner-devices-format.ts";
import type { SpaceRef } from "../shell/space-ref.ts";
import { agentMarkState } from "../ui/index.ts";
import {
  agentIdentity,
  type AgentTerminalVm,
  type SidebarAgentTarget,
  type SidebarRowState,
  spaceKey,
} from "./sidebar-row.ts";
import {
  computerName,
  folderName,
  groupSpaces,
  resolveComputerStatusInfo,
} from "./spaces-model.ts";

/** The Space an agent is listed under. A worktree counts as its checkout. */
export interface SidebarAgentPlace {
  readonly key: string;
  readonly name: string;
  /** The Space or the worktree itself, or `null` outside of Spaces. */
  readonly space: SpaceRef | null;
  readonly branch: string;
}

export interface SidebarAgent {
  readonly target: SidebarAgentTarget;
  readonly title: string;
  readonly program: string;
  readonly place: SidebarAgentPlace;
  readonly state: SidebarRowState;
  /** Its computer or its Remote machine cannot be reached. */
  readonly off: boolean;
  readonly since: number;
  /** It runs in a terminal that no tab shows. */
  readonly withoutTab: boolean;
  readonly helpers: readonly SidebarAgent[];
}

export interface SidebarAgentSources {
  readonly computers: readonly ComputerGroupSliceVm[];
  readonly inbox: SidebarInboxSliceVm | undefined;
  /** What waits, for the new devices in it. */
  readonly waiting?: WaitingSliceVm | undefined;
  /** Keys of the agents whose tab was closed. They end in a moment, so they are not listed. */
  readonly closing?: ReadonlySet<string>;
}

/** An entry about an agent in a terminal, not about what a Bot works on. */
type TerminalEntry = InboxEntrySliceVm & { readonly target: AgentTerminalVm };

function ofTerminal(entry: InboxEntrySliceVm): readonly TerminalEntry[] {
  const { target } = entry;
  return target.kind === "terminal" ? [{ ...entry, target }] : [];
}

function placeOutsideSpaces(entry: TerminalEntry, computer: string): SidebarAgentPlace {
  // Its folder says more than the computer, which many of them share.
  const name = entry.spaceName || folderName(entry.cwd) || computer;
  const key = `place:${entry.target.environmentId}:${name}`;
  return { key, name, space: null, branch: "" };
}

function ofEntry(entry: TerminalEntry): SidebarAgentTarget {
  return { target: entry.target, entry, placed: false };
}

/**
 * Every agent in a terminal once, in the order of the places: Spaces with their worktrees, then
 * agents without a Space. Plain terminals are tabs, and what a Bot works on is with its Bot, so
 * neither is in it (decision 0227).
 */
export function collectAgents(sources: SidebarAgentSources): readonly SidebarAgent[] {
  const { computers, inbox, closing } = sources;
  const entries = new Map(
    (inbox?.entries ?? [])
      .flatMap(ofTerminal)
      .map((entry) => [inboxTargetKey(entry.target), entry] as const)
      .filter(([key]) => !closing?.has(key)),
  );
  const waiting = new Map(waitingAgents(inbox).map((agent) => [agent.key, agent]));
  // Until the tabs of a core are listed, nothing says that one of its agents has none.
  const listedCores = new Set(
    computers
      .flatMap((computer) => computer.spaces)
      .flatMap(({ environmentId, terminals }) =>
        terminals.map(({ coreId }) => `${environmentId}:${coreId}`),
      ),
  );
  const hasNoTab = (target: AgentTerminalVm, { space }: SidebarAgentPlace) =>
    space === null && listedCores.has(`${target.environmentId}:${target.coreId}`);

  const nameOf = (id: string, reported: string) => {
    const computer = computers.find(({ environmentId }) => environmentId === id);
    return computer ? computerName(computer) : reported;
  };

  /** The agent a helper works for, or the entry itself. Only entries that are listed count. */
  const rootOf = (entry: TerminalEntry) => {
    let current = entry;
    for (let step = 0; step < 8; step += 1) {
      const { parentCoreId: coreId, parentTerminalId: terminalId } = current;
      if (!coreId || !terminalId) return current;
      const { environmentId } = current.target;
      const parent = entries.get(
        inboxTargetKey({ kind: "terminal", environmentId, coreId, terminalId }),
      );
      if (!parent) return current;
      current = parent;
    }
    return current;
  };
  const helpersOf = new Map<string, TerminalEntry[]>();
  for (const entry of entries.values()) {
    const root = rootOf(entry);
    if (root === entry) continue;
    const key = inboxTargetKey(root.target);
    helpersOf.set(key, [...(helpersOf.get(key) ?? []), entry]);
  }

  const make = (
    target: SidebarAgentTarget,
    own: { readonly title: string; readonly program: string; readonly given?: string | null },
    place: SidebarAgentPlace,
    offline: boolean,
  ): SidebarAgent => {
    const { entry } = target;
    const key = agentIdentity(target);
    const waits = waiting.get(key);
    const off = offline || Boolean(entry?.computerOffline);
    const helpers = (helpersOf.get(key) ?? []).map((helper) =>
      make(ofEntry(helper), { title: "", program: "" }, place, offline),
    );
    // A helper is out of sight until its agent is open, so its agent asks for it.
    const needs = waits !== undefined || helpers.some((helper) => helper.state === "needs");
    const calm = entry?.attention.snoozed ? "snoozed" : (agentMarkState(entry?.state) ?? "idle");
    return {
      target,
      title: own.given || entry?.title || own.title || waits?.name || target.target.terminalId,
      program: own.program || entry?.agent || "",
      place,
      // An operation that waits on a computer out of reach still counts, and is answered there.
      state: needs ? "needs" : off ? "idle" : calm,
      off,
      since: waits?.since ?? entry?.since ?? 0,
      withoutTab: entry !== null && hasNoTab(target.target, place),
      helpers,
    };
  };

  const agents = new Map<string, SidebarAgent>();
  for (const computer of computers) {
    const computerOff = resolveComputerStatusInfo(computer).offlineVisual;
    for (const { space, members } of groupSpaces(computer.spaces)) {
      for (const member of members) {
        const place = {
          key: spaceKey(space),
          name: space.displayName,
          space: member,
          branch: member.branch ?? "",
        };
        const offline = computerOff || !member.online;
        for (const { coreId, terminalId, ...terminal } of member.terminals) {
          const { environmentId } = member;
          const target: AgentTerminalVm = { kind: "terminal", environmentId, coreId, terminalId };
          const key = inboxTargetKey(target);
          const entry = entries.get(key) ?? null;
          const listed = entry ? rootOf(entry) === entry : terminal.isAgent && !terminal.resting;
          if (!listed || agents.has(key) || closing?.has(key)) continue;
          const own = {
            title: terminal.title,
            given: terminal.givenName ?? null,
            program: terminal.isAgent ? terminal.programKey : "",
          };
          agents.set(key, make({ target, entry, placed: !offline }, own, place, offline));
        }
      }
    }
  }

  for (const [key, entry] of entries) {
    if (agents.has(key) || rootOf(entry) !== entry) continue;
    const computer = nameOf(entry.target.environmentId, entry.computerName);
    const place = placeOutsideSpaces(entry, computer);
    agents.set(key, make(ofEntry(entry), { title: "", program: "" }, place, false));
  }

  // An operation to approve whose agent is in none of the lists.
  for (const approval of (inbox?.approvals ?? []).filter(isPending)) {
    const { environmentId, coreId, terminalId, computerOffline } = approval;
    const target: AgentTerminalVm = { kind: "terminal", environmentId, coreId, terminalId };
    const key = approvalKey(approval);
    if (entries.has(key) || agents.has(key)) continue;
    const name = nameOf(environmentId, approval.computerName);
    const place = {
      key: `place:${environmentId}:${name}`,
      name,
      space: null,
      branch: "",
    };
    const own = { title: "", program: approval.agent };
    agents.set(
      key,
      make(
        {
          target,
          entry: null,
          placed: false,
          ...(terminalId === "" && {
            request: {
              ref: { kind: "operation", environmentId, id: approval.id },
              line: approval.action,
              icon: null,
            },
          }),
        },
        own,
        place,
        computerOffline,
      ),
    );
  }
  for (const { device, since } of sources.waiting?.things ?? []) {
    if (!device) continue;
    const { environmentId, deviceId } = device;
    const computer = nameOf(environmentId, device.computerName);
    const ref = { kind: "device", environmentId, id: deviceId } as const;
    agents.set(requestKey(ref), {
      target: {
        target: { kind: "terminal", environmentId, coreId: "", terminalId: "" },
        entry: null,
        placed: false,
        request: { ref, line: `Asks to open ${computer}`, icon: deviceIcon(device.kind) },
      },
      title: device.name || "New device",
      program: "",
      place: { key: `place:${environmentId}:${computer}`, name: computer, space: null, branch: "" },
      state: "needs",
      off: false,
      since,
      withoutTab: false,
      helpers: [],
    });
  }
  return [...agents.values()];
}
