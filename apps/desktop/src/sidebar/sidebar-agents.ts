import type {
  InboxEntrySliceVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { waitingAgents } from "../inbox/needs-you.ts";
import { agentMarkState } from "../ui/index.ts";
import { isBotQuiet } from "./sidebar-bot-rows.ts";
import {
  BOT_CORE_PREFIX,
  entryKey,
  type SidebarAgentTarget,
  type SidebarBotMark,
  type SidebarRowState,
  spaceKey,
} from "./sidebar-row.ts";
import {
  computerName,
  folderName,
  groupSpaces,
  resolveComputerStatusInfo,
} from "./spaces-model.ts";

/** The Space or the Bot an agent is listed under. A worktree counts as its checkout. */
export interface SidebarAgentPlace {
  readonly key: string;
  readonly name: string;
  /** The Space or the worktree itself, or empty. */
  readonly spaceId: string;
  readonly branch: string;
  readonly bot: SidebarBotMark | null;
}

export interface SidebarAgent {
  readonly target: SidebarAgentTarget;
  readonly title: string;
  readonly program: string;
  readonly place: SidebarAgentPlace;
  readonly state: SidebarRowState;
  /** Its computer cannot be reached. */
  readonly off: boolean;
  readonly since: number;
  /** It runs in a terminal that no tab shows. */
  readonly withoutTab: boolean;
  readonly helpers: readonly SidebarAgent[];
}

export interface SidebarAgentSources {
  readonly spaces: SidebarSpacesSliceVm;
  readonly inbox: SidebarInboxSliceVm | undefined;
  readonly bots: SidebarBotsSliceVm | undefined;
  /** Keys of the agents whose tab was closed. They end in a moment, so they are not listed. */
  readonly closing?: ReadonlySet<string>;
}

/** How many agents wait for the person. Mute stops pushes only. */
export function countNeedsYou(inbox: SidebarInboxSliceVm | undefined): number {
  return waitingAgents(inbox).length;
}

function isOfBot([key]: readonly [string, unknown]): boolean {
  return key.startsWith(BOT_CORE_PREFIX);
}

function placeOutsideSpaces(
  entry: InboxEntrySliceVm,
  bots: SidebarBotsSliceVm | undefined,
  computer: string,
) {
  const place = { spaceId: "", branch: "" };
  if (!entry.coreId.startsWith(BOT_CORE_PREFIX)) {
    // Its folder says more than the computer, which many of them share.
    const name = entry.spaceName || folderName(entry.cwd) || computer;
    return { ...place, key: `place:${entry.environmentId}:${name}`, name, bot: null };
  }
  const id = entry.coreId.slice(BOT_CORE_PREFIX.length);
  const bot = [...(bots?.activeBots ?? []), ...(bots?.pausedBots ?? [])].find(
    (candidate) => candidate.botId === id,
  );
  return {
    ...place,
    key: entry.coreId,
    name: bot?.name ?? (entry.spaceName || "Bot"),
    bot: {
      seed: bot?.avatarSeed ?? 0,
      tone: bot && !isBotQuiet(bot) ? bot.avatarTone : null,
    },
  };
}

/**
 * Every agent once, in the order of the places: Spaces with their worktrees, agents without a
 * Space, then what Bots work on. Plain terminals are tabs, so they are not in it.
 */
export function collectAgents(sources: SidebarAgentSources): readonly SidebarAgent[] {
  const { spaces, inbox, bots, closing } = sources;
  const stays = ([key]: readonly [string, unknown]) => !closing?.has(key);
  const entries = new Map(
    (inbox?.entries ?? []).map((entry) => [entryKey(entry), entry] as const).filter(stays),
  );
  const waiting = new Map(waitingAgents(inbox).map((agent) => [entryKey(agent), agent]));

  const nameOf = (one: { readonly environmentId: string; readonly computerName: string }) => {
    const computer = spaces.computers.find(
      ({ environmentId }) => environmentId === one.environmentId,
    );
    return computer ? computerName(computer) : one.computerName;
  };

  /** The agent a helper works for, or the entry itself. Only entries that are listed count. */
  const rootOf = (entry: InboxEntrySliceVm) => {
    let current = entry;
    for (let step = 0; step < 8; step += 1) {
      const { parentCoreId: coreId, parentTerminalId: terminalId } = current;
      const parent = coreId && terminalId ? entries.get(entryKey({ coreId, terminalId })) : null;
      if (!parent) return current;
      current = parent;
    }
    return current;
  };
  const helpersOf = new Map<string, InboxEntrySliceVm[]>();
  for (const entry of entries.values()) {
    const root = rootOf(entry);
    if (root === entry) continue;
    helpersOf.set(entryKey(root), [...(helpersOf.get(entryKey(root)) ?? []), entry]);
  }

  const make = (
    target: SidebarAgentTarget,
    own: { readonly title: string; readonly program: string; readonly given?: string | null },
    place: SidebarAgentPlace,
    offline: boolean,
  ): SidebarAgent => {
    const { entry } = target;
    const waits = waiting.get(entryKey(target));
    const off = offline || Boolean(entry?.computerOffline);
    const helpers = (helpersOf.get(entryKey(target)) ?? []).map((helper) =>
      make({ ...helper, entry: helper, placed: false }, { title: "", program: "" }, place, offline),
    );
    // A helper is out of sight until its agent is open, so its agent asks for it.
    const needs = waits !== undefined || helpers.some((helper) => helper.state === "needs");
    const calm = entry?.snoozed ? "snoozed" : (agentMarkState(entry?.state) ?? "idle");
    return {
      target,
      title: own.given || entry?.title || own.title || waits?.name || target.terminalId,
      program: own.program || entry?.agent || "",
      place,
      state: off ? "idle" : needs ? "needs" : calm,
      off,
      since: waits?.since ?? entry?.since ?? 0,
      withoutTab: entry !== null && place.spaceId === "" && place.bot === null,
      helpers,
    };
  };

  const agents = new Map<string, SidebarAgent>();
  for (const computer of spaces.computers) {
    const offline = resolveComputerStatusInfo(computer).offlineVisual;
    for (const { space, members } of groupSpaces(computer.spaces)) {
      for (const member of members) {
        const place = {
          key: spaceKey(space.environmentId, space.spaceId),
          name: space.displayName,
          spaceId: member.spaceId,
          branch: member.branch ?? "",
          bot: null,
        };
        for (const terminal of member.terminals) {
          const key = entryKey(terminal);
          const entry = entries.get(key) ?? null;
          const listed = entry ? rootOf(entry) === entry : terminal.isAgent && !terminal.resting;
          if (!listed || agents.has(key) || closing?.has(key)) continue;
          const own = {
            title: terminal.title,
            given: terminal.givenName ?? null,
            program: terminal.isAgent ? terminal.programKey : "",
          };
          const target = {
            ...terminal,
            environmentId: member.environmentId,
            entry,
            placed: member.environmentId === spaces.activeEnvironmentId,
          };
          agents.set(key, make(target, own, place, offline));
        }
      }
    }
  }

  const others = [...entries].filter(([key, entry]) => !agents.has(key) && rootOf(entry) === entry);
  for (const [key, entry] of [
    ...others.filter((other) => !isOfBot(other)),
    ...others.filter(isOfBot),
  ]) {
    const place = placeOutsideSpaces(entry, bots, nameOf(entry));
    const agent = make(
      { ...entry, entry, placed: false },
      { title: "", program: "" },
      place,
      false,
    );
    // A Bot that does not run has nothing to say, unless it still waits for an answer.
    if (place.bot?.tone === null && agent.state !== "needs") continue;
    agents.set(key, agent);
  }

  // An operation to approve whose agent is in none of the lists.
  for (const approval of inbox?.approvals ?? []) {
    const key = entryKey(approval);
    if (approval.state !== "pending" || entries.has(key) || agents.has(key)) continue;
    const { environmentId, computerOffline } = approval;
    const name = nameOf(approval);
    const place = { key: `place:${environmentId}:${name}`, name, spaceId: "", branch: "" };
    const own = { title: "", program: approval.agent };
    agents.set(
      key,
      make(
        { ...approval, entry: null, placed: false },
        own,
        { ...place, bot: null },
        computerOffline,
      ),
    );
  }
  return [...agents.values()];
}
