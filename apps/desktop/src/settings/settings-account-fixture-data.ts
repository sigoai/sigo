import type {
  AccountSnapshot,
  ComputerSnapshot,
  ComputersSnapshot,
  SidebarBotsSliceVm,
} from "sigo-native";

import type { PersonalAccessTokenSummaryData } from "./AccessTokensSettingsPage.tsx";
import type { ModelsComputerOverviewEntry } from "./models-types.ts";
import type { CloudUsageSummaryData } from "./PlanAndUsageSettingsPage.tsx";

export function makeSettingsAccountSnap(signedIn: boolean, canManagePats = true): AccountSnapshot {
  return {
    phase: signedIn ? "signedIn" : "signedOut",
    serviceOrigin: "https://api.sigo.sh",
    serverHost: "api.sigo.sh",
    official: true,
    accountId: signedIn ? "acc-1" : "",
    accountName: signedIn ? "zio-314" : "",
    accountEmail: signedIn ? "zio@sigo.sh" : "",
    provider: signedIn ? "GitHub" : "",
    failureCode: "",
    linkedNoticeServer: "",
    linkedNoticeAccount: "",
    unreachedComputers: [],
    credentialSource: signedIn
      ? canManagePats
        ? "interactiveSession"
        : "personalAccessToken"
      : "",
    canManagePersonalAccessTokens: signedIn && canManagePats,
    serviceSwitchError: "",
    relayOrigin: "https://relay.sigo.sh",
    hasCachedJwt: signedIn,
    jwtExpiresAtMs: signedIn ? 1_800_000_000_000 : 0,
    confirmation: {
      hasPendingConfirmation: false,
      confirmId: 0,
      confirmActionKind: "",
      confirmTitle: "",
      confirmMessage: "",
      confirmTarget: "",
      confirmLabel: "",
      confirmCancelLabel: "",
      confirmDestructive: false,
    },
  };
}

export function makeSettingsSidebarBots(): SidebarBotsSliceVm {
  return {
    signedIn: true,
    problem: null,
    activeBots: [
      {
        botId: "bot-iris",
        environmentId: "env-cloud-1",
        name: "Iris",
        avatarSeed: 1,
        avatarTone: 2,
        unread: false,
        needsYouCount: 0,
        paused: false,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: false,
        lastMessagePreview: "",
        lastActivityLabel: "",
        route: "/?bot=bot-iris&env=env-cloud-1",
      },
      {
        botId: "bot-juno",
        environmentId: "env-local",
        name: "Juno",
        avatarSeed: 3,
        avatarTone: 4,
        unread: false,
        needsYouCount: 0,
        paused: false,
        offlineQueueCount: 0,
        offlineComputerName: null,
        quotaExhausted: false,
        lastMessagePreview: "",
        lastActivityLabel: "",
        route: "/?bot=bot-juno&env=env-local",
      },
    ],
    pausedBots: [],
    hiddenBotIds: [],
    newBotRoute: "/?bot=new&env=env-local",
    // oxlint-disable-next-line sigo/terminology -- matches SidebarBotsSliceVm contract field from SIGO-1106
    hasWorkspacesEntry: true,
    mentionWaiting: false,
    // oxlint-disable-next-line sigo/terminology -- matches SidebarBotsSliceVm contract field from SIGO-1106
    workspaces: [],
    explainer: {
      explainerEntryVisible: false,
      explainerCount: 0,
      hasExplainerUnread: false,
    },
    footerAttentionDot: false,
  };
}

export function makePlanUsageFixture(plan: string): CloudUsageSummaryData {
  if (plan === "free") {
    return {
      accountId: "acc-1",
      day: "2026-12-20",
      plan: "free",
      limitSeconds: 0,
      usedSeconds: 0,
      remainingSeconds: 0,
      usageRatio: 0,
      warning80: false,
      exhausted: false,
      resetsAt: "2026-12-21T08:00:00Z",
      environments: [],
    };
  }
  const isMax = plan === "max";
  const limitSeconds = isMax ? 57_600 : 14_400;
  const usedSeconds = isMax ? 10_800 : 12_240;
  return {
    accountId: "acc-1",
    day: "2026-12-20",
    plan: isMax ? "max" : "pro",
    limitSeconds,
    usedSeconds,
    remainingSeconds: Math.max(0, limitSeconds - usedSeconds),
    usageRatio: usedSeconds / limitSeconds,
    warning80: usedSeconds / limitSeconds >= 0.8,
    exhausted: false,
    resetsAt: "2026-12-21T08:00:00Z",
    environments: [
      {
        environmentId: "env-cloud-1",
        name: "Cloud computer",
        state: "running",
        activeBackupKey: null,
        updatedAt: 1_766_200_000_000,
      },
    ],
  };
}

export function makeModelsFixtureEntries(
  view: "empty" | "connected" | "attention",
): readonly ModelsComputerOverviewEntry[] {
  if (view === "empty") {
    return [
      {
        environmentId: "env-local",
        name: "MacBook Pro",
        isLocal: true,
        online: true,
        overview: {
          environmentId: "env-local",
          credentials: [],
          detectedClis: [],
          codingPlans: [],
          botModels: [],
          quotaWindows: [],
        },
      },
    ];
  }
  const attention = view === "attention";
  return [
    {
      environmentId: "env-local",
      name: "MacBook Pro",
      isLocal: true,
      online: true,
      overview: {
        environmentId: "env-local",
        credentials: [
          {
            id: "cred-ant",
            environmentId: "env-local",
            provider: "anthropic",
            mode: "api_key",
            baseUrl: "https://api.anthropic.com",
            keyLast4: "4f2a",
            status: attention ? "invalid_key" : "working",
            checkedAt: 1_766_200_000_000,
            region: "",
            protocol: "anthropic",
            createdAt: 1_766_100_000_000,
            updatedAt: 1_766_200_000_000,
          },
          {
            id: "cred-or",
            environmentId: "env-local",
            provider: "openrouter",
            mode: "api_key",
            baseUrl: "https://openrouter.ai/api/v1",
            keyLast4: "91d0",
            status: attention ? "out_of_credit" : "working",
            checkedAt: 1_766_200_000_000,
            region: "",
            protocol: "openai",
            createdAt: 1_766_100_000_000,
            updatedAt: 1_766_200_000_000,
          },
        ],
        detectedClis: [],
        codingPlans: [
          {
            codingPlan: "codex",
            displayName: "Codex",
            state: "ready",
            credentialId: "",
            checkedAt: 1_766_200_000_000,
          },
          ...(attention
            ? [
                {
                  codingPlan: "claude-code",
                  displayName: "Claude Code",
                  state: "sign_in_required",
                  credentialId: "",
                  checkedAt: null,
                },
              ]
            : []),
        ],
        botModels: [
          {
            botId: "bot-juno",
            brain: {
              mode: "coding_plan",
              provider: "openai",
              modelId: "o3",
              credentialId: "",
              cliKind: "codex",
              effort: "medium",
            },
            routineCheap: null,
            updatedAt: 1_766_200_000_000,
          },
          {
            botId: "bot-iris",
            brain: {
              mode: "api_key",
              provider: "anthropic",
              modelId: "claude-sonnet-4-5",
              credentialId: "cred-ant",
              cliKind: "",
              effort: "",
            },
            routineCheap: null,
            updatedAt: 1_766_200_000_000,
          },
        ],
        quotaWindows: [],
      },
      balances: {
        "cred-or": {
          credentialId: "cred-or",
          provider: "openrouter",
          status: "available",
          formatted: "$12.40 left",
        },
      },
    },
    {
      environmentId: "env-offline",
      name: "home-mini",
      isLocal: false,
      online: false,
    },
  ];
}

export function makeTokensFixtureList(): readonly PersonalAccessTokenSummaryData[] {
  const base = 1_795_000_000_000;
  return [
    {
      id: "pat-1",
      name: "GitHub Actions deploy",
      displayPrefix: "sigo_pat_Ab3x",
      expiresAt: base + 60 * 86_400_000,
      lastUsedAt: base - 7_200_000,
      createdAt: base - 30 * 86_400_000,
    },
    {
      id: "pat-2",
      name: "staging agent",
      displayPrefix: "sigo_pat_Q7mK",
      expiresAt: null,
      lastUsedAt: base - 300_000,
      createdAt: base - 60 * 86_400_000,
    },
    {
      id: "pat-3",
      name: "old laptop CI",
      displayPrefix: "sigo_pat_9fTz",
      expiresAt: 1_700_000_000_000,
      lastUsedAt: 1_699_000_000_000,
      createdAt: 1_690_000_000_000,
    },
  ];
}

export type FixtureSnapBundle = {
  readonly account: AccountSnapshot;
  readonly computer: ComputerSnapshot;
  readonly computers: ComputersSnapshot;
};
