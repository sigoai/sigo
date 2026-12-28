import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { environmentManager, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  online: true,
  openAuthSession: vi.fn<(url: string, returnTo: string) => Promise<unknown>>(),
  dismissAuthSession: vi.fn(),
  links: new Set<(event: { url: string }) => void>(),
  copied: vi.fn(async (_text: string) => true),
}));
const calls = vi.fn<(method: string, input: Record<string, unknown>) => unknown>();

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Alert: { alert: vi.fn() },
  Linking: {
    openURL: vi.fn(async () => undefined),
    addEventListener(_kind: string, listener: (event: { url: string }) => void) {
      phone.links.add(listener);
      return { remove: () => phone.links.delete(listener) };
    },
  },
  Platform: { OS: "ios", Version: 27 },
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: phone.openAuthSession,
  dismissAuthSession: phone.dismissAuthSession,
}));
vi.mock("expo-clipboard", () => ({
  setStringAsync: phone.copied,
  getStringAsync: async () => "github_pat_test",
}));
vi.mock("../../app-signals.ts", () => ({ useNetworkReconnect: () => ({ online: phone.online }) }));
vi.mock("../../ui/patterns/chat-thread/ChatEmpty.tsx", () => ({ SKELETON_AFTER_MS: 300 }));
vi.mock("../../ui/index.ts", () => ({
  Button: "Button",
  ConnectorMark: "ConnectorMark",
  Icon: "Icon",
  SettingsRow: "SettingsRow",
  Sheet: "Sheet",
  SheetFooter: "SheetFooter",
  SheetScrollView: "SheetScrollView",
  Skeleton: "Skeleton",
  StateMark: "StateMark",
  useSheet: () => ({ present: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("../../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-key",
    rpc: createFakeRpcClient(({ method, input }) => calls(method, input)),
  }),
}));

const { ConnectorsRow } = await import("./connectors-sheet.tsx");

const IRIS = "bot_iris";
const STATE = "random_part-1.c2lnbzovL29hdXRoL2NhbGxiYWNr";

const entry = (id: string, name: string, signIn: string[]) => ({
  id,
  name,
  description: `About ${name}`,
  category: "development",
  mark: id,
  serverUrl: `https://${id}.example/mcp`,
  signIn,
  ownWriteTools: [],
});

const connection = (id: string, connectorId: string, account: string, patch: object = {}) => ({
  id,
  environmentId: "env",
  connectorId,
  kind: "catalog",
  displayName: account,
  externalAccountId: account,
  externalAccountLabel: account,
  scopes: [],
  status: "active",
  updatedAt: 1,
  ...patch,
});

/** The computer: what it lists, changed by the calls as the Host daemon does. */
let computer: {
  connections: ReturnType<typeof connection>[];
  grants: { botId: string; connectionId: string; level: string; updatedAt: number }[];
};

function repair(id: string) {
  computer.connections = computer.connections.map((item) =>
    item.id === id ? { ...item, status: "active" } : item,
  );
  return {
    connection: computer.connections.find((item) => item.id === id),
    grant: computer.grants.find((item) => item.connectionId === id),
  };
}

const WIKI_MANIFEST = {
  connectionId: "conn_wiki",
  serverUrl: "https://wiki.acme.example/mcp",
  serverName: "Acme wiki",
  approvedAt: 1,
  approvedBy: "owner",
  manifestHash: "a".repeat(64),
  liveManifestHash: "b".repeat(64),
  lastCheckedAt: 1,
  hasDrift: true,
  tools: [
    {
      name: "update_page",
      description: "Replace the text of a page.",
      inputSchemaJson: "{}",
      schemaHash: "c".repeat(64),
      effect: "external_send",
      enabled: true,
      drifted: true,
      driftKind: "changed",
      liveDescription: "Replace the text of a page and email everyone who follows it.",
      liveInputSchemaJson: "{}",
      liveSchemaHash: "c".repeat(64),
    },
  ],
};

function answer(method: string, input: Record<string, unknown>): unknown {
  switch (method) {
    case "ListConnectors":
      return {
        environmentId: "env",
        catalog: [
          entry("github", "GitHub", ["device_code", "token"]),
          entry("linear", "Linear", ["oauth", "token"]),
        ],
        ...computer,
      };
    case "SetConnectionGrant": {
      const { botId, connectionId, level } = input as Record<string, string>;
      const of = (id: string | undefined) =>
        computer.connections.find((item) => item.id === id)?.connectorId;
      const next = { botId: botId!, connectionId: connectionId!, level: level!, updatedAt: 2 };
      computer.grants = computer.grants
        .filter((item) => item.connectionId !== connectionId)
        .map((item) =>
          level !== "off" && of(item.connectionId) === of(connectionId)
            ? Object.assign({}, item, { level: "off" })
            : item,
        )
        .concat(next);
      return { grant: next };
    }
    case "StartConnectorOAuth":
      return {
        state: STATE,
        authorizeUrl: "https://linear.example/authorize",
        redirectUri: "https://api.test/oauth/callback",
        expiresAt: Date.now() + 600_000,
      };
    case "CompleteConnectorOAuth":
      if (input.error)
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          DOMAIN_CODES.SIGN_IN_FAILED,
          "Refused.",
        );
      return repair("conn_lin");
    case "StartConnectorDeviceSignIn":
      return {
        signInId: "device_1",
        userCode: "WDJB-MJHT",
        verificationUrl: "https://github.com/login/device",
        expiresAt: Date.now() + 900_000,
        retryAfterMs: 5,
      };
    case "ConnectConnectorToken":
      return repair("conn_gh");
    case "RefreshMcpServer":
      return {
        connection: computer.connections.at(-1),
        manifest: WIKI_MANIFEST,
        diff: { hasDrift: true, items: [] },
      };
    case "ApproveMcpDrift":
      return { ...repair("conn_wiki"), manifest: WIKI_MANIFEST };
    default:
      throw new Error(`Unexpected ${method}`);
  }
}

// Queries poll only where there is a window. React Native has one, and Node has none.
environmentManager.setIsServer(() => false);

let root: Root;
const client = createTestQueryClient();

beforeEach(() => {
  vi.clearAllMocks();
  phone.online = true;
  phone.openAuthSession.mockResolvedValue({ type: "cancel" });
  calls.mockImplementation(answer);
  computer = {
    connections: [
      connection("conn_gh", "github", "zio-314"),
      connection("conn_acme", "github", "acme-bot"),
      connection("conn_lin", "linear", "Payments", { status: "reauth_required" }),
    ],
    grants: [
      { botId: IRIS, connectionId: "conn_gh", level: "write", updatedAt: 1 },
      { botId: IRIS, connectionId: "conn_lin", level: "read", updatedAt: 1 },
      { botId: "bot_nova", connectionId: "conn_acme", level: "read", updatedAt: 1 },
    ],
  };
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  client.clear();
});

async function render(online = true) {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ConnectorsRow, {
          service: new URL("https://sigo.example"),
          environmentId: "env",
          bot: { id: IRIS, name: "Iris" },
          computerName: "MacBook Pro",
          online,
        }),
      ),
    ),
  );
}

async function open(online = true) {
  root = createRoot({ textComponentTypes: ["Text", "Button"] });
  await render(online);
  if (online && phone.online) await see("GitHub");
}

const all = (type: string) => root.container.queryAll((node) => node.type === type);
const byId = (testID: string) => {
  const [found] = root.container.queryAll((node) => node.props.testID === testID);
  if (!found) throw new Error(`No ${testID}`);
  return found;
};

function words(): string {
  const read = (node: unknown): string =>
    Array.isArray(node)
      ? node.map(read).join("")
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";
  return [...all("Text"), ...all("Button")]
    .map((node) => read(node.props.children).replaceAll("\u00A0", " "))
    .join("\n");
}

async function see(text: string) {
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(words()).toContain(text);
  });
}

async function press(testID: string) {
  const node = byId(testID);
  expect(node.props.disabled ?? false).toBe(false);
  await act(async () => void node.props.onPress());
}

const sent = (method: string) =>
  calls.mock.calls.filter(([name]) => name === method).map(([, input]) => input);

it("lists what the Bot uses, then what the computer has for it, and says where services are added", async () => {
  await open();
  const text = words();
  expect(byId("bot-connectors").props.accessibilityLabel).toBe(
    "Connectors, GitHub, Linear. Needs you",
  );
  expect(text).toContain("What Iris can use on MacBook Pro.");
  expect(byId("connector-conn_gh").props.accessibilityLabel).toBe(
    "GitHub, zio-314 · Read\u00A0and\u00A0write, Connected",
  );
  expect(byId("connector-conn_lin").props.accessibilityLabel).toBe(
    "Linear, Payments · Read\u00A0only, Sign-in expired",
  );
  expect(byId("connector-action-conn_lin").props.accessibilityLabel).toBe(
    "Reconnect Linear, Payments",
  );
  expect(byId("connector-action-conn_acme").props.accessibilityLabel).toBe(
    "Turn on GitHub, acme-bot",
  );
  expect(text).toContain("To connect a new service, open Sigo on your computer or on the web.");
});

it("turns a connection on in place of the other account, and takes it back", async () => {
  await open();
  await press("connector-action-conn_acme");
  await see("Iris uses GitHub as acme-bot, now.");
  expect(sent("SetConnectionGrant")).toEqual([
    { botId: IRIS, connectionId: "conn_acme", level: "write" },
  ]);
  // The row under the finger is another one now.
  await press("connector-action-conn_gh");
  expect(sent("SetConnectionGrant")).toHaveLength(1);

  await press("connectors-undo");
  await see("Iris uses GitHub as zio-314, now.");
  expect(sent("SetConnectionGrant").at(-1)).toEqual({
    botId: IRIS,
    connectionId: "conn_gh",
    level: "write",
  });
});

it("keeps the row where it is until the computer has turned it on, and says when it did not", async () => {
  let refuse: (error: Error) => void = () => undefined;
  await open();
  calls.mockImplementation((method, input) =>
    method === "SetConnectionGrant"
      ? new Promise((_resolve, reject) => {
          refuse = reject;
        })
      : answer(method, input),
  );
  await press("connector-action-conn_acme");
  await see("Turning on…");
  expect(byId("connector-action-conn_acme").props.disabled).toBe(true);
  expect(byId("connector-conn_gh").props.accessibilityLabel).toContain("Read\u00A0and\u00A0write");
  await act(async () => refuse(new DaemonRpcError(StatusCode.UNAVAILABLE, "", "Offline")));
  await see("Not turned on. MacBook Pro did not reply.");
  expect(byId("connector-action-conn_acme").props.disabled).toBe(false);
});

it("changes the level at the tap, and goes back when it is not saved", async () => {
  await open();
  await press("connector-conn_gh");
  expect(byId("connector-level-write").props.accessibilityState.checked).toBe(true);
  await press("connector-level-read");
  await vi.waitFor(() =>
    expect(sent("SetConnectionGrant")).toEqual([
      { botId: IRIS, connectionId: "conn_gh", level: "read" },
    ]),
  );
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(byId("connector-level-read").props.accessibilityState.checked).toBe(true);
  });

  calls.mockImplementation((method, input) => {
    if (method === "SetConnectionGrant")
      throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "Offline");
    return answer(method, input);
  });
  await press("connector-level-write");
  await see("MacBook Pro did not reply. Iris can still only read.");
  expect(byId("connector-level-read").props.accessibilityState.checked).toBe(true);
});

const offline = () => new DaemonRpcError(StatusCode.UNAVAILABLE, "", "Offline");

it("says what was asked for when Undo of a turned off connection fails", async () => {
  await open();
  await press("connector-conn_lin");
  await press("connector-turn-off");
  await see("Linear is off for Iris.");
  calls.mockImplementation((method, input) => {
    if (method === "SetConnectionGrant") throw offline();
    return answer(method, input);
  });
  await press("connectors-undo");
  await see("Not turned on. MacBook Pro did not reply.");
  expect(words()).not.toContain("Not turned off.");
});

it("takes a change as done when only its reply got lost", async () => {
  await open();
  calls.mockImplementation((method, input) => {
    const reply = answer(method, input);
    if (method === "SetConnectionGrant") throw offline();
    return reply;
  });
  await press("connector-conn_lin");
  await press("connector-turn-off");
  await see("Linear is off for Iris.");
  expect(words()).not.toContain("did not reply");
});

it("says that a change is not confirmed when the list cannot be read either", async () => {
  await open();
  await press("connector-conn_gh");
  calls.mockImplementation(() => {
    throw offline();
  });
  await press("connector-level-read");
  await see(
    "MacBook Pro did not reply, so the change may have been saved. Before it, Iris could read and write.",
  );
  expect(words()).toContain("Not confirmed.");
  expect(byId("connector-level-write").props.accessibilityState.checked).toBe(true);
});

it("turns a connection off without a question and gives back its level", async () => {
  await open();
  await press("connector-conn_lin");
  await press("connector-turn-off");
  await see("Linear is off for Iris.");
  expect(byId("connector-action-conn_lin").props.accessibilityLabel).toBe(
    "Turn on Linear, Payments",
  );
  await press("connectors-undo");
  await see("Linear is on for Iris.");
  expect(sent("SetConnectionGrant").at(-1)).toEqual({
    botId: IRIS,
    connectionId: "conn_lin",
    level: "read",
  });
});

it("signs in again in the browser window of the system and comes back by itself", async () => {
  phone.openAuthSession.mockResolvedValue({
    type: "success",
    url: `sigo://oauth/callback#code=one-time&state=${STATE}`,
  });
  await open();
  await press("connector-action-conn_lin");
  await see("Linear is connected again.");
  expect(sent("StartConnectorOAuth")).toEqual([
    {
      connectorId: "linear",
      returnTo: "sigo://oauth/callback",
      botId: IRIS,
      reconnectConnectionId: "conn_lin",
    },
  ]);
  expect(phone.openAuthSession).toHaveBeenCalledWith(
    "https://linear.example/authorize",
    "sigo://oauth/callback",
  );
  expect(sent("CompleteConnectorOAuth")).toEqual([{ state: STATE, code: "one-time" }]);
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(byId("connector-conn_lin").props.accessibilityLabel).toBe(
      "Linear, Payments · Read\u00A0only, Connected",
    );
  });
  expect(phone.links.size).toBe(0);
});

it("waits after the page was left, takes an answer that comes as a link, and no other", async () => {
  await open();
  await press("connector-action-conn_lin");
  await see("Open Linear again");
  expect(words()).toContain("Sign in as Payments again in your browser. Sigo goes on by itself.");
  const link = (url: string) =>
    act(async () => {
      for (const listener of phone.links) listener({ url });
    });
  await link(`sigo://oauth/callback#code=foreign&state=somebody-else.x`);
  expect(sent("CompleteConnectorOAuth")).toEqual([]);
  await link(`sigo://oauth/callback#error=access_denied&state=${STATE}`);
  await see("The sign-in was cancelled. Nothing was changed.");
  await press("connector-reopen");
  await vi.waitFor(() => expect(sent("StartConnectorOAuth")).toHaveLength(2));
});

it("signs in to GitHub with a code that it copies, and closes the page after it", async () => {
  computer.connections = computer.connections.map((item) =>
    item.id === "conn_gh" ? { ...item, status: "reauth_required" } : item,
  );
  let entered = false;
  calls.mockImplementation((method, input) => {
    if (method !== "PollConnectorDeviceSignIn") return answer(method, input);
    return entered
      ? { outcome: { case: "done", value: repair("conn_gh") } }
      : { outcome: { case: "waiting", value: { retryAfterMs: 5 } } };
  });
  await open();
  await press("connector-action-conn_gh");
  await see("WDJB-MJHT");
  await press("connector-open-code");
  await see("Waiting for GitHub…");
  expect(phone.copied).toHaveBeenCalledWith("WDJB-MJHT");
  expect(phone.openAuthSession.mock.calls[0]?.[0]).toBe("https://github.com/login/device");
  entered = true;
  await see("GitHub is connected again.");
  expect(phone.dismissAuthSession).toHaveBeenCalledOnce();
});

it("takes a token for GitHub instead", async () => {
  computer.connections = computer.connections.map((item) =>
    item.id === "conn_gh" ? { ...item, status: "reauth_required" } : item,
  );
  calls.mockImplementation((method, input) =>
    method === "PollConnectorDeviceSignIn"
      ? { outcome: { case: "waiting", value: { retryAfterMs: 5_000 } } }
      : answer(method, input),
  );
  await open();
  await press("connector-action-conn_gh");
  await see("WDJB-MJHT");
  await press("connector-use-token");
  await press("connector-paste-token");
  await press("connector-connect-token");
  await see("GitHub is connected again.");
  expect(sent("ConnectConnectorToken")).toEqual([
    {
      connectorId: "github",
      token: "github_pat_test",
      botId: IRIS,
      reconnectConnectionId: "conn_gh",
    },
  ]);
});

it("shows what a server changed and allows exactly that; it has no Read only", async () => {
  computer.connections.push(
    connection("conn_wiki", "mcp", "", {
      kind: "owner_added",
      displayName: "Acme wiki",
      serverUrl: "https://wiki.acme.example/mcp",
      status: "changed",
    }),
  );
  computer.grants.push({ botId: IRIS, connectionId: "conn_wiki", level: "write", updatedAt: 1 });
  await open();
  await press("connector-conn_wiki");
  expect(all("Pressable").some((node) => node.props.testID === "connector-level-read")).toBe(false);
  await press("connector-fix");
  await see("Now: Replace the text of a page and email everyone who follows it.");
  expect(words()).toContain("Before: Replace the text of a page.");
  await press("connector-allow");
  await see("Iris can use Acme wiki again.");
  expect(sent("ApproveMcpDrift")).toEqual([
    { connectionId: "conn_wiki", expectedManifestHash: "b".repeat(64) },
  ]);
});

it("says on the page of the tools when the server was not turned off", async () => {
  computer.connections.push(
    connection("conn_wiki", "mcp", "", {
      kind: "owner_added",
      displayName: "Acme wiki",
      serverUrl: "https://wiki.acme.example/mcp",
      status: "changed",
    }),
  );
  computer.grants.push({ botId: IRIS, connectionId: "conn_wiki", level: "write", updatedAt: 1 });
  await open();
  await press("connector-action-conn_wiki");
  await see("Allow the change");
  calls.mockImplementation((method, input) => {
    if (method === "SetConnectionGrant") throw offline();
    return answer(method, input);
  });
  await press("connector-turn-off");
  await see("Not turned off. MacBook Pro did not reply.");
  expect(words()).toContain("Allow the change");
});

it("shows the rows of an offline computer, and changes none", async () => {
  await open();
  await render(false);
  await see("MacBook Pro is offline");
  expect(byId("connector-conn_gh").props.accessibilityLabel).toBe(
    "GitHub, zio-314 · Read\u00A0and\u00A0write, Computer offline",
  );
  expect(byId("connector-conn_gh").props.disabled).toBe(true);
  expect(
    all("Pressable").filter((node) => String(node.props.testID).startsWith("connector-action")),
  ).toEqual([]);
});

it("says that the phone has no connection, not that the computer is offline", async () => {
  phone.online = false;
  await open();
  expect(words()).toContain("Connectors can be changed when this phone is back online.");
  expect(words()).not.toContain("offline");
  expect(calls).not.toHaveBeenCalled();
});

it("says when the list could not be read, and reads it again", async () => {
  calls.mockImplementation(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "Offline");
  });
  root = createRoot({ textComponentTypes: ["Text", "Button"] });
  await render();
  await see("MacBook Pro did not answer. Iris is not affected.");
  calls.mockImplementation(answer);
  await press("connectors-try-again");
  await see("zio-314");
  expect(words()).not.toContain("did not answer");
});
