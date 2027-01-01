import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  InboxTargetVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
} from "sigo-native";

import { approvalKey, inboxTargetKey } from "../inbox/inbox-target.ts";
import { waitingAgents } from "../inbox/needs-you.ts";
import { isPending } from "../inbox/operation-approval.ts";
import type { SpaceRef } from "../shell/space-ref.ts";
import { agentMarkState } from "../ui/index.ts";
import { isBotQuiet } from "./sidebar-bot-rows.ts";
import {
  agentIdentity,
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
  /** The Space or the worktree itself, or `null` outside of Spaces. */
  readonly space: SpaceRef | null;
  readonly branch: string;
  readonly bot: SidebarBotMark | null;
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
  readonly bots: SidebarBotsSliceVm | undefined;
  /** Keys of the agents whose tab was closed. They end in a moment, so they are not listed. */
  readonly closing?: ReadonlySet<string>;
}

function placeOutsideSpaces(
  entry: InboxEntrySliceVm,
  bots: SidebarBotsSliceVm | undefined,
  computer: string,
): { readonly place: SidebarAgentPlace; readonly resting: boolean } {
  const { target } = entry;
  const place = { space: null, branch: "" };
  if (target.kind === "terminal") {
    // Its folder says more than the computer, which many of them share.
    const name = entry.spaceName || folderName(entry.cwd) || computer;
    return {
      place: { ...place, key: `place:${target.environmentId}:${name}`, name, bot: null },
      resting: false,
    };
  }
  const { environmentId, botId } = target;
  const bot = [...(bots?.activeBots ?? []), ...(bots?.pausedBots ?? [])].find(
    (candidate) => candidate.botId === botId && candidate.environmentId === environmentId,
  );
  const resting = !bot || isBotQuiet(bot);
  const seed = bot?.avatarSeed ?? entry.botAvatar?.seed ?? 0;
  return {
    place: {
      ...place,
      key: `bot:${environmentId}:${botId}`,
      name: bot?.name ?? (entry.spaceName || "Bot"),
      bot: { seed, tone: resting ? null : bot.avatarTone },
    },
    resting,
  };
}

function ofEntry(entry: InboxEntrySliceVm): SidebarAgentTarget {
  return { target: entry.target, entry, placed: false };
}

function idOf(target: InboxTargetVm): string {
  return target.kind === "terminal" ? target.terminalId : target.taskId;
}

/**
 * Every agent once, in the order of the places: Spaces with their worktrees, agents without a
 * Space, then what Bots work on. Plain terminals are tabs, so they are not in it.
 */
export function collectAgents(sources: SidebarAgentSources): readonly SidebarAgent[] {
  const { computers, inbox, bots, closing } = sources;
  const entries = new Map(
    (inbox?.entries ?? [])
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
  const hasNoTab = ({ target }: InboxEntrySliceVm, { space }: SidebarAgentPlace) =>
    space === null &&
    target.kind === "terminal" &&
    listedCores.has(`${target.environmentId}:${target.coreId}`);

  const nameOf = (id: string, reported: string) => {
    const computer = computers.find(({ environmentId }) => environmentId === id);
    return computer ? computerName(computer) : reported;
  };

  /** The agent a helper works for, or the entry itself. Only entries that are listed count. */
  const rootOf = (entry: InboxEntrySliceVm) => {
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
  const helpersOf = new Map<string, InboxEntrySliceVm[]>();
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
    const resting = entry?.attention.snoozed ? "snoozed" : (agentMarkState(entry?.state) ?? "idle");
    // An idle agent waits for its helpers, so it works while one of them does. One that is done
    // stays done until it is read, as in `arrange_inbox` of `sigo-inbox`.
    const calm =
      resting === "idle" && helpers.some((helper) => helper.state === "working")
        ? "working"
        : resting;
    return {
      target,
      title: own.given || entry?.title || own.title || waits?.name || idOf(target.target),
      program: own.program || entry?.agent || "",
      place,
      // An operation that waits on a computer out of reach still counts, and is answered there.
      state: needs ? "needs" : off ? "idle" : calm,
      off,
      since: waits?.since ?? entry?.since ?? 0,
      withoutTab: entry !== null && hasNoTab(entry, place),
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
          bot: null,
        };
        const offline = computerOff || !member.online;
        for (const { coreId, terminalId, ...terminal } of member.terminals) {
          const { environmentId } = member;
          const target: InboxTargetVm = { kind: "terminal", environmentId, coreId, terminalId };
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

  const others = [...entries].filter(([key, entry]) => !agents.has(key) && rootOf(entry) === entry);
  for (const [key, entry] of [
    ...others.filter(([, entry]) => entry.target.kind === "terminal"),
    ...others.filter(([, entry]) => entry.target.kind !== "terminal"),
  ]) {
    const computer = nameOf(entry.target.environmentId, entry.computerName);
    const { place, resting } = placeOutsideSpaces(entry, bots, computer);
    const agent = make(ofEntry(entry), { title: "", program: "" }, place, false);
    // A Bot that does not run has nothing to say, unless it still waits for an answer.
    if (resting && agent.state !== "needs") continue;
    agents.set(key, agent);
  }

  // An operation to approve whose agent is in none of the lists.
  for (const approval of (inbox?.approvals ?? []).filter(isPending)) {
    const { environmentId, coreId, terminalId, computerOffline } = approval;
    const target: InboxTargetVm = { kind: "terminal", environmentId, coreId, terminalId };
    const key = approvalKey(approval);
    if (entries.has(key) || agents.has(key)) continue;
    const name = nameOf(environmentId, approval.computerName);
    const place = {
      key: `place:${environmentId}:${name}`,
      name,
      space: null,
      branch: "",
      bot: null,
    };
    const own = { title: "", program: approval.agent };
    agents.set(
      key,
      make(
        {
          target,
          entry: null,
          placed: false,
          ...(terminalId === "" && { request: approval }),
        },
        own,
        place,
        computerOffline,
      ),
    );
  }
  return [...agents.values()];
}
