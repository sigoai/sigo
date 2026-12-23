import type {
  ComputerFoldVm,
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  TerminalTargetVm,
} from "sigo-native";

import { sameTerminal, terminalKey } from "../shell/terminal-ref.ts";
import { menuLabel, resolveAgentMark } from "../ui/index.ts";
import { buildBotRows } from "./sidebar-bot-rows.ts";
import { newSpaceUnavailableReason } from "./sidebar-menus.ts";
import {
  agentEntries,
  type AgentEntry,
  computerIcon,
  computerKey,
  countNeedsYou,
  groupSpaces,
  markOf,
  rollUp,
  type SidebarAgentTarget,
  type SidebarGroups,
  type SidebarMark,
  type SidebarRow,
  type SpaceGroup,
  spaceKey,
} from "./sidebar-row.ts";
import {
  formatRelativeTime,
  resolveComputerStatusInfo,
  resolveComputerUpdate,
  resolveRemoteMachineNotice,
} from "./spaces-model.ts";

export interface SidebarCurrent {
  readonly home: boolean;
  /** Route of the page over the work area, or empty. */
  readonly route: string;
  /** Terminal in front: a Peek first, then the focused pane. */
  readonly terminal: TerminalTargetVm | null;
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

class TreeBuilder {
  readonly #input: SidebarTreeInput;
  readonly #entries: ReadonlyMap<string, AgentEntry>;
  readonly #helpers = new Map<string, AgentEntry[]>();

  constructor(input: SidebarTreeInput) {
    this.#input = input;
    const entries = agentEntries(input.inbox?.entries ?? []);
    this.#entries = new Map(entries.map((entry) => [terminalKey(entry), entry]));
    for (const entry of entries) {
      const root = this.#rootOf(entry);
      if (root === entry) continue;
      const list = this.#helpers.get(terminalKey(root)) ?? [];
      list.push(entry);
      this.#helpers.set(terminalKey(root), list);
    }
  }

  /** The agent a helper works for, or the entry itself. Only entries that are listed count. */
  #rootOf(agent: AgentEntry): AgentEntry {
    let current = agent;
    for (let step = 0; step < 8; step += 1) {
      const { parentCoreId, parentTerminalId } = current.entry;
      if (!parentCoreId || !parentTerminalId) return current;
      const parent = this.#entries.get(
        terminalKey({
          environmentId: current.environmentId,
          coreId: parentCoreId,
          terminalId: parentTerminalId,
        }),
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
      helpers: this.#helpers.get(terminalKey(target)) ?? [],
    };
  }

  /** Row of an agent that only Inbox knows. */
  #agentItem(agent: AgentEntry, place: string, branch: string): AgentItem {
    const { title, agent: program } = agent.entry;
    return this.#item(agent, { title, program, isAgent: true }, place, branch);
  }

  #isCurrent(terminal: TerminalTargetVm): boolean {
    const { current } = this.#input;
    return !current.home && current.route === "" && sameTerminal(current.terminal, terminal);
  }

  #spaceItems(group: SpaceGroup): readonly AgentItem[] {
    return group.members.flatMap((space) =>
      space.terminals.flatMap((terminal) => {
        const place = {
          environmentId: space.environmentId,
          coreId: terminal.coreId,
          terminalId: terminal.terminalId,
        };
        const agent = this.#entries.get(terminalKey(place));
        if (terminal.resting && !agent) return [];
        if (agent && this.#rootOf(agent) !== agent) return [];
        const target = { ...place, entry: agent?.entry ?? null };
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
      computer.spaces.flatMap(({ environmentId, terminals }) =>
        terminals.map(({ coreId, terminalId }) =>
          terminalKey({ environmentId, coreId, terminalId }),
        ),
      ),
    );
    return [...this.#entries.values()]
      .filter(
        (agent) =>
          agent.environmentId === computer.environmentId &&
          !placed.has(terminalKey(agent)) &&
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
      key: `agent:${terminalKey(item.target)}`,
      target: { kind: "agent", agent: item.target },
      level: options.level,
      name: item.name,
      icon: null,
      program: item.program,
      selected: this.#isCurrent(item.target),
      unread: Boolean(entry?.unread) && mark === null && !options.off,
      off: options.off,
      mark,
      extra: options.extra ?? "",
      expanded: null,
      addLabel: "",
      addOff: false,
      retryLabel: "",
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
      this.#isCurrent(item.target) || item.helpers.some((helper) => this.#isCurrent(helper));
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
    const update = resolveComputerUpdate(computer);
    const off = status.offlineVisual;
    const key = computerKey(computer.environmentId);
    const groups = groupSpaces(computer.spaces).map((group) => ({
      space: group.space,
      members: group.members,
      items: this.#spaceItems(group).filter(isUnpinned),
    }));
    const loose = this.#looseItems(computer).filter(isUnpinned);
    const inUse = computer.environmentId === slice.activeEnvironmentId;
    const machines = computer.remoteMachines.flatMap((machine) => this.#machineRow(machine));
    const holds = groups.length + loose.length + machines.length > 0;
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
        retryLabel: update ? `Try ${computer.name} again` : "",
        last: !open,
        tip: [
          [computer.name, status.label].filter(Boolean).join(", "),
          ...(update ? [update.detail] : []),
        ].join("\n"),
      },
    ];
    if (!open) return rows;

    const paneInFront = !current.home && current.route === "";
    for (const { space, members, items } of groups) {
      const front = inUse
        ? members.find(
            (member) =>
              member.coreId === slice.activeCoreId && member.spaceId === slice.activeSpaceId,
          )
        : undefined;
      const active = front !== undefined;
      const spaceOff = off || !space.online;
      const machineName = space.machineName ?? "";
      const spaceOpen = this.#isSpaceOpen(spaceKey(space), active);
      const listed = items.some((item) =>
        [item.target, ...item.helpers].some((agent) => this.#isCurrent(agent)),
      );
      const pinnedInFront = this.#pinnedInFront();
      rows.push({
        key: spaceKey(space),
        target: {
          kind: "space",
          computer,
          space,
          openSpace: front ?? space,
        },
        level: 1,
        name: space.displayName,
        icon: "folder",
        program: "",
        selected: active && paneInFront && !pinnedInFront && (!spaceOpen || !listed),
        unread: false,
        off: spaceOff,
        mark: spaceOff ? null : rollUp(items.map((item) => item.mark)),
        extra: machineName,
        expanded: items.length > 0 ? spaceOpen : null,
        addLabel: spaceOff ? "" : `New in ${space.displayName}`,
        addOff: false,
        retryLabel: "",
        last: false,
        tip: [
          machineName ? `${space.displayName} on ${machineName}` : space.displayName,
          !off && spaceOff && "Offline",
        ]
          .filter(Boolean)
          .join(", "),
      });
      if (spaceOpen) {
        for (const item of items) rows.push(...this.#branch(item, { level: 2, off: spaceOff }));
      }
    }
    for (const item of loose) rows.push(...this.#branch(item, { level: 1, off }));
    rows.push(...machines);
    const end = rows.at(-1);
    if (end) rows[rows.length - 1] = { ...end, last: true };
    return rows;
  }

  /** A row of its own only when the Remote machine has no Space to stand for it, or is offline. */
  #machineRow(machine: RemoteMachineGroupSliceVm): readonly SidebarRow[] {
    const notice = resolveRemoteMachineNotice(machine);
    if (!notice) return [];
    const row: SidebarRow = {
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
      extra: notice.label,
      expanded: null,
      addLabel: machine.online ? `New Space on ${machine.name}` : "",
      addOff: false,
      retryLabel: "",
      last: false,
      tip: `${machine.name}, ${notice.detail}`,
    };
    return [row];
  }

  #pinnedInFront(): boolean {
    return [...this.#entries.values()].some(
      (agent) => agent.entry.pinned && this.#isCurrent(agent),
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
        retryLabel: "",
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
