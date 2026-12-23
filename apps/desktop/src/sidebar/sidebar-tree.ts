import type {
  ComputerFoldVm,
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { menuLabel, resolveAgentMark } from "../ui/index.ts";
import { buildBotRows } from "./sidebar-bot-rows.ts";
import { newSpaceUnavailableReason } from "./sidebar-menus.ts";
import {
  agentEntries,
  type AgentEntry,
  computerIcon,
  computerKey,
  countNeedsYou,
  entryKey,
  markOf,
  rollUp,
  type SidebarAgentTarget,
  type SidebarGroups,
  type SidebarMark,
  type SidebarRow,
  spaceKey,
} from "./sidebar-row.ts";
import {
  formatRelativeTime,
  resolveComputerStatusInfo,
  resolveRemoteMachineNotice,
} from "./spaces-model.ts";

export interface SidebarCurrent {
  readonly home: boolean;
  /** Route of the page over the work area, or empty. */
  readonly route: string;
  /** Terminal in front (a Peek first, then the focused pane), or empty. */
  readonly terminalId: string;
}

export interface SidebarTreeInput {
  readonly spaces: SidebarSpacesSliceVm;
  readonly inbox: SidebarInboxSliceVm | undefined;
  readonly bots: SidebarBotsSliceVm | undefined;
  readonly current: SidebarCurrent;
  /** Computers that the person opened or folded. */
  readonly computerFolds: readonly ComputerFoldVm[];
  /** Spaces that the person opened or folded. */
  readonly unfolded: ReadonlySet<string>;
  readonly folded: ReadonlySet<string>;
  readonly verificationCodes: ReadonlyMap<string, string>;
  /** Devices waiting for approval on this computer. They are answered on Home. */
  readonly deviceApprovals: number;
  readonly nowMs: number;
}

interface AgentItem {
  readonly target: SidebarAgentTarget;
  readonly name: string;
  readonly program: string;
  readonly place: string;
  readonly branch: string;
  readonly mark: SidebarMark;
  readonly helpers: readonly AgentEntry[];
}

function isUnpinned(item: AgentItem): boolean {
  return !item.target.entry?.pinned;
}

interface SpaceGroup {
  readonly space: SidebarSpaceSliceVm;
  /** The Space and its worktrees, whose agents are listed with it (decision 0168). */
  readonly members: readonly SidebarSpaceSliceVm[];
}

function groupSpaces(spaces: readonly SidebarSpaceSliceVm[]): readonly SpaceGroup[] {
  const ids = new Set(spaces.map((space) => space.spaceId));
  const parentOf = (space: SidebarSpaceSliceVm) =>
    space.nested && space.parentSpaceId && ids.has(space.parentSpaceId)
      ? space.parentSpaceId
      : null;
  return spaces
    .filter((space) => parentOf(space) === null)
    .map((space) => ({
      space,
      members: [space, ...spaces.filter((other) => parentOf(other) === space.spaceId)],
    }));
}

class TreeBuilder {
  readonly #input: SidebarTreeInput;
  readonly #entries: ReadonlyMap<string, AgentEntry>;
  readonly #helpers = new Map<string, AgentEntry[]>();

  constructor(input: SidebarTreeInput) {
    this.#input = input;
    const entries = agentEntries(input.inbox?.entries ?? []);
    this.#entries = new Map(entries.map((entry) => [entryKey(entry), entry]));
    for (const entry of entries) {
      const root = this.#rootOf(entry);
      if (root === entry) continue;
      const list = this.#helpers.get(entryKey(root)) ?? [];
      list.push(entry);
      this.#helpers.set(entryKey(root), list);
    }
  }

  /** The agent a helper works for, or the entry itself. Only entries that are listed count. */
  #rootOf(agent: AgentEntry): AgentEntry {
    let current = agent;
    for (let step = 0; step < 8; step += 1) {
      const { parentCoreId, parentTerminalId } = current.entry;
      if (!parentCoreId || !parentTerminalId) return current;
      const parent = this.#entries.get(
        entryKey({ coreId: parentCoreId, terminalId: parentTerminalId }),
      );
      if (!parent) return current;
      current = parent;
    }
    return current;
  }

  #item(
    target: SidebarAgentTarget,
    own: { readonly title: string; readonly program: string; readonly isAgent: boolean },
    place: string,
    branch: string,
  ): AgentItem {
    const entry = target.entry;
    return {
      target,
      name: entry?.title || own.title || target.terminalId,
      program: (own.isAgent ? own.program : "") || entry?.agent || "",
      place,
      branch,
      mark: markOf(entry, !own.isAgent),
      helpers: this.#helpers.get(entryKey(target)) ?? [],
    };
  }

  /** Row of an agent that only Inbox knows. */
  #agentItem(agent: AgentEntry, place: string, branch: string): AgentItem {
    const { title, agent: program } = agent.entry;
    return this.#item(agent, { title, program, isAgent: true }, place, branch);
  }

  #isCurrent(terminalId: string): boolean {
    const { current } = this.#input;
    return !current.home && current.route === "" && current.terminalId === terminalId;
  }

  #spaceItems(group: SpaceGroup): readonly AgentItem[] {
    return group.members.flatMap((space) =>
      space.terminals.flatMap((terminal) => {
        const agent = this.#entries.get(entryKey(terminal));
        if (terminal.resting && !agent) return [];
        if (agent && this.#rootOf(agent) !== agent) return [];
        const target = {
          environmentId: space.environmentId,
          coreId: terminal.coreId,
          terminalId: terminal.terminalId,
          entry: agent?.entry ?? null,
        };
        return [
          this.#item(
            target,
            { title: terminal.title, program: terminal.programKey, isAgent: terminal.isAgent },
            group.space.displayName,
            space.branch ?? "",
          ),
        ];
      }),
    );
  }

  /** Agents that keep running with no place in a Space, listed after the Spaces. */
  #looseItems(computer: ComputerGroupSliceVm): readonly AgentItem[] {
    const placed = new Set(
      computer.spaces.flatMap((space) => space.terminals.map((terminal) => entryKey(terminal))),
    );
    return [...this.#entries.values()]
      .filter(
        (agent) =>
          agent.environmentId === computer.environmentId &&
          !placed.has(entryKey(agent)) &&
          this.#rootOf(agent) === agent,
      )
      .map((agent) => this.#agentItem(agent, agent.entry.spaceName || computer.name, ""));
  }

  #agentRow(
    item: AgentItem,
    options: {
      readonly level: SidebarRow["level"];
      readonly off: boolean;
      readonly extra?: string;
      readonly last?: boolean;
    },
  ): SidebarRow {
    const { entry } = item.target;
    const mark = options.off ? null : item.mark;
    const agent = item.program ? resolveAgentMark(item.program).label : "";
    const time = entry ? formatRelativeTime(entry.since, this.#input.nowMs) : "";
    const detail = [
      agent,
      item.place,
      item.branch,
      time && (time === "Now" ? "now" : `${time} ago`),
    ].filter(Boolean);
    return {
      key: `agent:${entryKey(item.target)}`,
      target: { kind: "agent", agent: item.target },
      level: options.level,
      name: item.name,
      icon: null,
      program: item.program,
      selected: this.#isCurrent(item.target.terminalId),
      unread: Boolean(entry?.unread) && mark === null && !options.off,
      off: options.off,
      mark,
      extra: options.extra ?? "",
      expanded: null,
      addLabel: "",
      addOff: false,
      last: options.last ?? false,
      tip: detail.length > 0 ? `${item.name}\n${detail.join(", ")}` : item.name,
    };
  }

  /** An agent and, while it or one of its helpers is in front, those helpers. */
  #branch(
    item: AgentItem,
    options: { level: 0 | 1 | 2; off: boolean; extra?: string; last?: boolean },
  ) {
    const open =
      this.#isCurrent(item.target.terminalId) ||
      item.helpers.some((helper) => this.#isCurrent(helper.terminalId));
    const helpers = open ? item.helpers : [];
    return [
      this.#agentRow(item, { ...options, last: Boolean(options.last) && helpers.length === 0 }),
      ...helpers.map((helper, index) =>
        this.#agentRow(this.#agentItem(helper, item.place, item.branch), {
          level: 3,
          off: options.off,
          last: Boolean(options.last) && index === helpers.length - 1,
        }),
      ),
    ];
  }

  /** What the person chose, else only the computer in use is open (decision 0168). */
  #isComputerOpen(environmentId: string, inUse: boolean): boolean {
    const chosen = this.#input.computerFolds.find((fold) => fold.environmentId === environmentId);
    return chosen?.open ?? inUse;
  }

  #isSpaceOpen(key: string, inUse: boolean): boolean {
    return (inUse || this.#input.unfolded.has(key)) && !this.#input.folded.has(key);
  }

  #computerRows(computer: ComputerGroupSliceVm): readonly SidebarRow[] {
    const { spaces: slice, current, nowMs, verificationCodes } = this.#input;
    const code = verificationCodes.get(computer.environmentId);
    const status = resolveComputerStatusInfo(computer, {
      nowMs,
      ...(code !== undefined && { verificationCode: code }),
    });
    const off = status.offlineVisual;
    const key = computerKey(computer.environmentId);
    const groups = groupSpaces(computer.spaces).map((group) => ({
      space: group.space,
      members: group.members,
      items: this.#spaceItems(group).filter(isUnpinned),
    }));
    const loose = this.#looseItems(computer).filter(isUnpinned);
    const inUse = computer.environmentId === slice.activeEnvironmentId;
    const holds = groups.length + loose.length + computer.remoteMachines.length > 0;
    const open = holds && this.#isComputerOpen(computer.environmentId, inUse && !off);
    const addUnavailable = newSpaceUnavailableReason(computer);
    const isOffline = !computer.online && status.label?.startsWith("Offline");

    const rows: SidebarRow[] = [
      {
        key,
        target: { kind: "computer", computer },
        level: 0,
        name: computer.name,
        icon: computerIcon(computer),
        program: "",
        selected: false,
        unread: false,
        off,
        mark: off
          ? null
          : rollUp([...groups.flatMap((group) => group.items), ...loose].map((item) => item.mark)),
        extra: isOffline ? "Offline" : (status.label ?? ""),
        expanded: holds ? open : null,
        // A computer that cannot be reached says so in its row.
        addLabel: off ? "" : menuLabel(`New Space on ${computer.name}`, addUnavailable),
        addOff: !off && addUnavailable !== null,
        last: !open,
        tip: [computer.name, status.label ?? ""].filter(Boolean).join(", "),
      },
    ];
    if (!open) return rows;

    const paneInFront = !current.home && current.route === "";
    for (const { space, members, items } of groups) {
      const active = inUse && members.some((member) => member.spaceId === slice.activeSpaceId);
      const spaceOpen = this.#isSpaceOpen(spaceKey(space.environmentId, space.spaceId), active);
      const listed = items.some((item) =>
        [item.target, ...item.helpers].some(({ terminalId }) => this.#isCurrent(terminalId)),
      );
      const pinnedInFront = this.#pinnedInFront();
      rows.push({
        key: spaceKey(space.environmentId, space.spaceId),
        target: {
          kind: "space",
          computer,
          space,
          openSpaceId: active ? slice.activeSpaceId : space.spaceId,
        },
        level: 1,
        name: space.displayName,
        icon: "folder",
        program: "",
        selected: active && paneInFront && !pinnedInFront && (!spaceOpen || !listed),
        unread: false,
        off,
        mark: off ? null : rollUp(items.map((item) => item.mark)),
        extra: "",
        expanded: items.length > 0 ? spaceOpen : null,
        addLabel: off ? "" : `New in ${space.displayName}`,
        addOff: false,
        last: false,
        tip: space.displayName,
      });
      if (spaceOpen) {
        for (const item of items) rows.push(...this.#branch(item, { level: 2, off }));
      }
    }
    for (const item of loose) rows.push(...this.#branch(item, { level: 1, off }));
    for (const machine of computer.remoteMachines) rows.push(this.#machineRow(machine));
    const end = rows.at(-1);
    if (end) rows[rows.length - 1] = { ...end, last: true };
    return rows;
  }

  #machineRow(machine: RemoteMachineGroupSliceVm): SidebarRow {
    const notice = resolveRemoteMachineNotice(machine);
    return {
      key: `machine:${machine.environmentId}:${machine.id}`,
      target: { kind: "machine", machine },
      level: 1,
      name: machine.name,
      icon: "server",
      program: "",
      selected: false,
      unread: false,
      off: !machine.online,
      mark: null,
      extra: machine.online ? "" : "Offline",
      expanded: null,
      addLabel: notice.showNewSpace ? `New Space on ${machine.name}` : "",
      addOff: false,
      last: false,
      tip: [machine.name, notice.label].filter(Boolean).join(", "),
    };
  }

  #pinnedInFront(): boolean {
    return [...this.#entries.values()].some(
      ({ entry, terminalId }) => entry.pinned && this.#isCurrent(terminalId),
    );
  }

  #pinnedRows(): readonly SidebarRow[] {
    return [...this.#entries.values()]
      .filter((agent) => agent.entry.pinned && this.#rootOf(agent) === agent)
      .flatMap((agent) => {
        const { computerOffline, spaceName } = agent.entry;
        return this.#branch(this.#agentItem(agent, spaceName, ""), {
          level: 0,
          off: computerOffline,
          extra: spaceName,
        });
      });
  }

  build(): SidebarGroups {
    const { inbox, current, spaces, deviceApprovals } = this.#input;
    const count = countNeedsYou(inbox, deviceApprovals);
    return {
      home: {
        key: "home",
        target: { kind: "home" },
        level: 0,
        name: "Home",
        icon: "home",
        program: "",
        selected: current.home && current.route === "",
        unread: false,
        off: false,
        mark: count > 0 ? "needs" : null,
        extra: count > 0 ? String(count) : "",
        expanded: null,
        addLabel: "",
        addOff: false,
        last: false,
        tip: "Home ⌘N",
      },
      pinned: this.#pinnedRows(),
      bots: this.#input.bots ? buildBotRows(this.#input.bots, current, inbox?.entries ?? []) : [],
      computers: spaces.computers.flatMap((computer) => this.#computerRows(computer)),
    };
  }
}

/** The one list of the sidebar (`DeskShell.dc.html`, decision 0168). Everything is listed once. */
export function buildSidebarTree(input: SidebarTreeInput): SidebarGroups {
  return new TreeBuilder(input).build();
}
