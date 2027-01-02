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
      newBotRoute: "/computers/env-local/bots/new",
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
    route: "/computers/env-local/bots/bot-deps",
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
        route: "/computers/env-local/bots/bot-iris",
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
        route: "/computers/env-local/bots/bot-sentry",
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
        route: "/computers/env-local/bots/bot-pr",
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
        route: "/computers/env-local/bots/bot-iris",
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
        route: "/computers/env-local/bots/bot-sentry",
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
        route: "/computers/env-local/bots/bot-iris",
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
        route: "/computers/env-local/bots/bot-sentry",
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
              route: "/personal/tasks",
            },
          ]
        : [
            {
              workspaceId: "ws-personal",
              name: "Personal",
              shared: false,
              route: "/personal/tasks",
            },
            {
              workspaceId: "ws-payments",
              name: "Payments",
              shared: true,
              route: "/payments/tasks",
            },
          ];

  return {
    signedIn: true,
    problem: null,
    activeBots,
    pausedBots: botsMode === "empty" ? [] : [pausedBot],
    hiddenBotIds: [],
    newBotRoute: "/computers/env-local/bots/new",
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
