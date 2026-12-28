import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

/** `empty` has no Bot yet, and the computer is too old to say which one the first would be. */
export type FixtureBotsMode = "signedOut" | "empty" | "populated" | "localOffline";
export type FixtureWorkspacesMode = "off" | "solo" | "shared";

/** 2026-12-23T12:00:00Z, the time of the sidebar fixtures. */
export const FIXTURE_NOW = 1_798_027_200_000;

export function makeFixtureBot(
  bot: Partial<SidebarBotItemSliceVm> & Pick<SidebarBotItemSliceVm, "botId" | "name">,
): SidebarBotItemSliceVm {
  const environmentId = bot.environmentId ?? "env-local";
  return {
    avatarSeed: 1,
    avatarTone: 1,
    unread: false,
    line: "Nothing to do",
    activity: null,
    sinceMs: null,
    quiet: false,
    offline: false,
    hidden: false,
    route: `/?bot=${bot.botId}&env=${environmentId}`,
    ...bot,
    environmentId,
  };
}

const ago = (minutes: number) => FIXTURE_NOW - minutes * 60_000;
const OFFLINE = { line: "MacBook Pro is offline", quiet: true, offline: true } as const;

const BOTS: Readonly<Record<FixtureBotsMode, readonly SidebarBotItemSliceVm[]>> = {
  signedOut: [],
  empty: [],
  populated: [
    makeFixtureBot({
      botId: "bot-iris",
      name: "Iris",
      unread: true,
      line: "Add an index to orders?",
      activity: "Needs you",
      sinceMs: ago(9),
    }),
    makeFixtureBot({
      botId: "bot-sentry",
      name: "Sentry on-call",
      avatarSeed: 3,
      avatarTone: 3,
      line: "Checking error 8F21",
      activity: "In progress",
      sinceMs: ago(2),
    }),
    makeFixtureBot({
      botId: "bot-pr",
      name: "PR acceptance",
      avatarSeed: 2,
      avatarTone: 2,
      ...OFFLINE,
    }),
    makeFixtureBot({
      botId: "bot-deps",
      name: "Dependency check",
      avatarSeed: 4,
      avatarTone: 4,
      line: "Paused by you",
      quiet: true,
    }),
  ],
  localOffline: [
    makeFixtureBot({ botId: "bot-iris", name: "Iris", ...OFFLINE }),
    makeFixtureBot({
      botId: "bot-sentry",
      name: "Sentry on-call",
      avatarSeed: 3,
      avatarTone: 3,
      line: "Checking error 8F21",
      activity: "In progress",
      sinceMs: ago(2),
    }),
  ],
};

const workspace = (workspaceId: string, name: string, tone: number, shared: boolean) => ({
  workspaceId,
  name,
  tone,
  shared,
  route: `/?workspaces=${workspaceId}`,
});
const PERSONAL = workspace("ws-personal", "Personal", 2, false);

const WORKSPACES = {
  off: [],
  solo: [PERSONAL],
  shared: [
    workspace("ws-payments", "Payments", 1, true),
    workspace("ws-crit", "Design Crit", 3, true),
    PERSONAL,
  ],
} as const satisfies Readonly<Record<FixtureWorkspacesMode, SidebarBotsSliceVm["workspaces"]>>;

export function makeFixtureBotsSlice(
  bots: FixtureBotsMode,
  workspaces: FixtureWorkspacesMode = "off",
  over: Partial<SidebarBotsSliceVm> = {},
): SidebarBotsSliceVm {
  const signedIn = bots !== "signedOut";
  return {
    signedIn,
    problem: null,
    bots: [...BOTS[bots]],
    firstBot: null,
    ownTasks: [],
    newBotRoute: "/?bot=new&env=env-local",
    workspaces: signedIn ? [...WORKSPACES[workspaces]] : [],
    explainersAvailable: false,
    footerAttentionDot: false,
    ...over,
  };
}
