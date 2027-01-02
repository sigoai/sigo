import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

export type FixtureBotsMode =
  | "signedOut"
  | "empty"
  | "populated"
  | "localOffline"
  | "quotaExhausted";
/** `unread`: the Service has not answered. `off`: it said that there is none. */
export type FixtureWorkspacesMode = "unread" | "off" | "solo" | "shared";

export function makeFixtureBotsSlice(
  botsMode: FixtureBotsMode,
  workspacesMode: FixtureWorkspacesMode,
  explainerVisible: boolean,
  explainerUnread: boolean,
  footerAttentionDot: boolean,
): SidebarBotsSliceVm {
  if (botsMode === "signedOut") {
    return {
      signedIn: false,
      problem: null,
      activeBots: [],
      pausedBots: [],
      hiddenBotIds: [],
      newBotRoute: "/?bot=new&env=env-local",
      mentionWaiting: false,
      workspaces: [],
      explainer: {
        explainerEntryVisible: false,
        explainerCount: 0,
        hasExplainerUnread: false,
      },
      footerAttentionDot,
    };
  }

  const pausedBot: SidebarBotItemSliceVm = {
    botId: "bot-deps",
    environmentId: "env-local",
    name: "Dependency check",
    avatarSeed: 4,
    avatarTone: 4,
    unread: false,
    needsYouCount: 0,
    inProgressCount: 0,
    paused: true,
    offlineQueueCount: 0,
    offlineComputerName: null,
    quotaExhausted: false,
    lastMessagePreview: "Paused",
    route: "/?bot=bot-deps&env=env-local",
  };

  let activeBots: SidebarBotItemSliceVm[] = [];
  if (botsMode === "populated") {
    activeBots = [
      {
        botId: "bot-iris",
        environmentId: "env-local",
        name: "Iris",
        avatarSeed: 1,
        avatarTone: 1,
        unread: true,
        needsYouCount: 2,
        inProgressCount: 0,
        paused: false,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: false,
        lastMessagePreview: "#43 guardrail awaiting approval",
        route: "/?bot=bot-iris&env=env-local",
      },
      {
        botId: "bot-sentry",
        environmentId: "env-local",
        name: "Sentry on-call",
        avatarSeed: 3,
        avatarTone: 3,
        unread: false,
        needsYouCount: 0,
        inProgressCount: 1,
        paused: false,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: false,
        lastMessagePreview: "Checking Sentry #88213",
        route: "/?bot=bot-sentry&env=env-local",
      },
      {
        botId: "bot-pr",
        environmentId: "env-local",
        name: "PR acceptance",
        avatarSeed: 2,
        avatarTone: 2,
        unread: false,
        needsYouCount: 0,
        inProgressCount: 2,
        paused: false,
        offlineQueueCount: 2,
        offlineComputerName: "MacBook Pro",
        quotaExhausted: false,
        lastMessagePreview: "MacBook Pro offline · 2 queued",
        route: "/?bot=bot-pr&env=env-local",
      },
    ];
  } else if (botsMode === "localOffline") {
    activeBots = [
      {
        botId: "bot-iris",
        environmentId: "env-local",
        name: "Iris",
        avatarSeed: 1,
        avatarTone: 1,
        unread: false,
        needsYouCount: 0,
        inProgressCount: 2,
        paused: false,
        offlineQueueCount: 2,
        offlineComputerName: "MacBook Pro",
        quotaExhausted: false,
        lastMessagePreview: "MacBook Pro offline · 2 queued",
        route: "/?bot=bot-iris&env=env-local",
      },
      {
        botId: "bot-sentry",
        environmentId: "env-local",
        name: "Sentry on-call",
        avatarSeed: 3,
        avatarTone: 3,
        unread: false,
        needsYouCount: 0,
        inProgressCount: 0,
        paused: false,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: false,
        lastMessagePreview: "Checking Sentry #88213",
        route: "/?bot=bot-sentry&env=env-local",
      },
    ];
  } else if (botsMode === "quotaExhausted") {
    activeBots = [
      {
        botId: "bot-iris",
        environmentId: "env-local",
        name: "Iris",
        avatarSeed: 1,
        avatarTone: 1,
        unread: true,
        needsYouCount: 2,
        inProgressCount: 0,
        paused: true,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: true,
        lastMessagePreview: "Paused · cloud time used up today",
        route: "/?bot=bot-iris&env=env-local",
      },
      {
        botId: "bot-sentry",
        environmentId: "env-local",
        name: "Sentry on-call",
        avatarSeed: 3,
        avatarTone: 3,
        unread: false,
        needsYouCount: 0,
        inProgressCount: 0,
        paused: true,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: true,
        lastMessagePreview: "Paused · cloud time used up today",
        route: "/?bot=bot-sentry&env=env-local",
      },
    ];
  }

  const workspaces =
    workspacesMode === "off"
      ? []
      : workspacesMode === "solo"
        ? [
            {
              workspaceId: "ws-personal",
              name: "Personal",
              shared: false,
              route: "/?workspaces=ws-personal",
            },
          ]
        : [
            {
              workspaceId: "ws-personal",
              name: "Personal",
              shared: false,
              route: "/?workspaces=ws-personal",
            },
            {
              workspaceId: "ws-payments",
              name: "Payments",
              shared: true,
              route: "/?workspaces=ws-payments",
            },
          ];

  return {
    signedIn: true,
    problem: null,
    activeBots,
    pausedBots: botsMode === "empty" ? [] : [pausedBot],
    hiddenBotIds: [],
    newBotRoute: "/?bot=new&env=env-local",
    mentionWaiting: false,
    workspaces: workspacesMode === "unread" ? null : workspaces,
    explainer: {
      explainerEntryVisible: explainerVisible,
      explainerCount: explainerVisible ? 3 : 0,
      hasExplainerUnread: explainerVisible && explainerUnread,
    },
    footerAttentionDot,
  };
}
