import type {
  ComputerEntrySnapshot,
  ComputersSnapshot,
  ConnectionUseVm,
  ConnectionVm,
  SidebarBotItemSliceVm,
  SidebarBotsSliceVm,
  SigoConnectorsModule,
} from "sigo-native";

import { makeOtherComputersFixture } from "./owner-devices-fixture-data.ts";
import { makeSettingsSidebarBots } from "./settings-account-fixture-data.ts";

// The sample data of the DeskConnectors board (docs/design/rules/sample-data.md).

const MACBOOK = "env-macbook";
export const MINI = "env-mini";

function bot(
  botId: string,
  environmentId: string,
  name: string,
  avatarSeed: number,
  avatarTone: number,
): SidebarBotItemSliceVm {
  return {
    botId,
    environmentId,
    name,
    avatarSeed,
    avatarTone,
    unread: false,
    needsYouCount: 0,
    inProgressCount: 0,
    paused: false,
    offlineQueueCount: 0,
    offlineComputerName: null,
    quotaExhausted: false,
    lastMessagePreview: "",
    route: `/computers/${environmentId}/bots/${botId}`,
  };
}

export function makeConnectorsBots(): SidebarBotsSliceVm {
  return {
    ...makeSettingsSidebarBots(),
    activeBots: [
      bot("iris", MACBOOK, "Iris", 1, 1),
      bot("on-call", MINI, "Sentry on-call", 3, 3),
      bot("acceptance", MACBOOK, "PR acceptance", 5, 2),
      bot("nova", MACBOOK, "Nova", 7, 5),
    ],
  };
}

export function makeConnectorsComputers(miniOnline: boolean): ComputersSnapshot {
  const base = makeOtherComputersFixture();
  const [sample] = base.computers;
  if (!sample) throw new Error("The computers fixture is empty.");
  const computer = (
    environmentId: string,
    name: string,
    online: boolean,
  ): ComputerEntrySnapshot => ({
    ...sample,
    environmentId,
    name,
    isSelf: environmentId === MACBOOK,
    status: online ? "online" : "offline",
    serviceOnline: online,
  });
  return {
    ...base,
    listed: true,
    computers: [computer(MACBOOK, "MacBook Pro", true), computer(MINI, "Mac mini", miniOnline)],
  };
}

type Use = readonly [botId: string, level: ConnectionUseVm["level"]];

const signIn = (
  id: string,
  name: string,
  account: string,
  ...uses: readonly Use[]
): ConnectionVm => ({
  id,
  name,
  mark: name.toLowerCase(),
  account,
  since: null,
  state: "connected",
  accessUrl: name === "GitHub" ? "https://github.com/apps/sigoai/installations/new" : null,
  addedByUrl: false,
  canSignIn: true,
  uses: uses.map(([botId, level]) => ({ botId, level })),
});

function rowsOf(environmentId: string, broken: boolean): readonly ConnectionVm[] {
  if (environmentId === MINI)
    return [
      signIn("mini-linear", "Linear", "Payments", ["on-call", "read"]),
      signIn("mini-sentry", "Sentry", "acme-app", ["on-call", "write"]),
    ];
  return [
    signIn("github", "GitHub", "zio-314", ["iris", "write"], ["acceptance", "write"]),
    signIn("github-one", "GitHub", "zio-314, only acme-app", ["nova", "read"]),
    {
      ...signIn("linear", "Linear", "Payments", ["nova", "read"], ["iris", "write"]),
      state: broken ? "expired" : "connected",
    },
    signIn("sentry", "Sentry", "acme-app", ["iris", "read"]),
    signIn("notion", "Notion", "Payments wiki", ["nova", "write"]),
    signIn("vercel", "Vercel", "zio-314"),
    {
      ...signIn("wiki", "Acme wiki", "wiki.acme.example", ["iris", "write"]),
      mark: null,
      state: broken ? "changed" : "connected",
      addedByUrl: true,
    },
  ];
}

const never = () => new Promise<never>(() => undefined);

/** Answers as the computers of a board view would, and remembers what was asked. */
export function createConnectorsSource(
  view: string,
  onCall: (call: string) => void,
  onListed: (environmentId: string) => void,
): SigoConnectorsModule {
  const ended = new Set<string>();
  return {
    list(environmentId) {
      if (view === "loading" || view === "slow") return never();
      if (view === "error") return Promise.reject(new Error("offline"));
      if (view === "empty") return Promise.resolve({ connections: [] });
      const connections = rowsOf(environmentId, view === "broken").filter(
        ({ id }) => !ended.has(id),
      );
      setTimeout(() => onListed(environmentId), 0);
      return Promise.resolve({ connections });
    },
    disconnect(environmentId, connectionId) {
      onCall(`disconnect:${environmentId}:${connectionId}`);
      if (view === "disconnecting") return never();
      if (view === "unreachable") return Promise.reject(new Error("offline"));
      ended.add(connectionId);
      const manualRevocation = {
        message:
          "Linear did not confirm that the sign-in ended. To be sure, remove Sigo in the settings of Linear.",
        url: "https://linear.app/settings/account/security",
      };
      return Promise.resolve({
        manualRevocation: view === "notConfirmed" ? manualRevocation : null,
      });
    },
  };
}
