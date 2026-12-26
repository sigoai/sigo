import type {
  ComputerEntrySnapshot,
  ComputersSnapshot,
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
    paused: false,
    offlineQueueCount: 0,
    offlineComputerName: null,
    quotaExhausted: false,
    lastMessagePreview: "",
    lastActivityLabel: "",
    route: `/?bot=${botId}&env=${environmentId}`,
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

const CATALOG = ["GitHub", "Linear", "Sentry", "Notion", "Vercel"].map((name) => ({
  id: name.toLowerCase(),
  name,
  mark: name.toLowerCase(),
  accessUrl: name === "GitHub" ? "https://github.com/apps/sigoai/installations/new" : null,
}));

const signIn = (id: string, connectorId: string, account: string, status = "active") => ({
  id,
  connectorId,
  kind: "catalog",
  displayName: account,
  account,
  status,
  authorizedAt: null,
  serverUrl: null,
});
const grant = (botId: string, connectionId: string, level: string) => ({
  botId,
  connectionId,
  level,
});

function answerOf(environmentId: string, broken: boolean) {
  if (environmentId === MINI)
    return {
      catalog: CATALOG,
      connections: [
        signIn("mini-sentry", "sentry", "acme-app"),
        signIn("mini-linear", "linear", "Payments"),
      ],
      grants: [grant("on-call", "mini-sentry", "write"), grant("on-call", "mini-linear", "read")],
    };
  return {
    catalog: CATALOG,
    connections: [
      signIn("github", "github", "zio-314"),
      signIn("github-one", "github", "zio-314, only acme-app"),
      signIn("linear", "linear", "Payments", broken ? "reauth_required" : "active"),
      signIn("sentry", "sentry", "acme-app"),
      signIn("notion", "notion", "Payments wiki"),
      signIn("vercel", "vercel", "zio-314"),
      {
        ...signIn("wiki", "mcp", "", broken ? "changed" : "active"),
        kind: "owner_added",
        displayName: "Acme wiki",
        serverUrl: "https://wiki.acme.example/mcp",
      },
    ],
    grants: [
      grant("iris", "github", "write"),
      grant("acceptance", "github", "write"),
      grant("nova", "github-one", "read"),
      grant("nova", "linear", "read"),
      grant("iris", "linear", "write"),
      grant("iris", "sentry", "read"),
      grant("nova", "notion", "write"),
      grant("iris", "wiki", "write"),
      grant("iris", "vercel", "off"),
    ],
  };
}

const NOTHING = JSON.stringify({ catalog: CATALOG, connections: [], grants: [] });
const never = () => new Promise<string>(() => undefined);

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
      if (view === "empty") return Promise.resolve(NOTHING);
      const answer = answerOf(environmentId, view === "broken");
      const connections = answer.connections.filter(({ id }) => !ended.has(id));
      setTimeout(() => onListed(environmentId), 0);
      return Promise.resolve(JSON.stringify({ ...answer, connections }));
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
      return Promise.resolve(
        JSON.stringify(view === "notConfirmed" ? { manualRevocation } : { manualRevocation: null }),
      );
    },
  };
}
