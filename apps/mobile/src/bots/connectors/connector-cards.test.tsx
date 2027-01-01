import type { BotDecisionCardView, ConnectorDecisionPayload } from "@sigo/bots/contract";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  openAuthSession: vi.fn<(url: string, returnTo: string) => Promise<unknown>>(),
  online: true,
  /** The sheet stays open. */
  present: vi.fn(() => new Promise<void>(() => undefined)),
}));
const calls = vi.fn<(method: string, input: Record<string, unknown>) => unknown>();
const onNotNow = vi.fn();

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn(), addEventListener: () => ({ remove: () => undefined }) },
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios", Version: 27 },
  Pressable: "Pressable",
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: phone.openAuthSession,
  dismissAuthSession: vi.fn(),
}));
vi.mock("../../app-signals.ts", () => ({ useNetworkReconnect: () => ({ online: phone.online }) }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("react-native-reanimated", async () =>
  (await import("../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../../ui/primitives/button/Button.tsx", () => ({ Button: "Button" }));
vi.mock("../../ui/primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../ui/index.ts", () => ({
  Button: "Button",
  ConnectorMark: "ConnectorMark",
  useSheet: () => ({ present: phone.present, cancel: vi.fn() }),
}));
vi.mock("./connectors-sheet.tsx", () => ({ ConnectorsSheet: "ConnectorsSheet" }));
vi.mock("../../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-key",
    rpc: createFakeRpcClient(({ method, input }) => calls(method, input)),
  }),
}));

const { useConnectorCards } = await import("./use-connector-cards.tsx");

const STATE = "random_part-1.c2lnbzovL29hdXRoL2NhbGxiYWNr";

const connection = (id: string, connectorId: string, account: string) => ({
  id,
  environmentId: "env",
  connectorId,
  kind: "catalog",
  displayName: account,
  externalAccountId: account,
  externalAccountLabel: account,
  scopes: [],
  status: "reauth_required",
  updatedAt: 1,
});
const entry = (id: string, name: string, signIn: string[]) => ({
  id,
  name,
  description: name,
  category: "development",
  mark: id,
  serverUrl: `https://${id}.example/mcp`,
  signIn,
  ownWriteTools: [],
});

function answer(method: string): unknown {
  switch (method) {
    case "ListConnectors":
      return {
        environmentId: "env",
        catalog: [
          entry("linear", "Linear", ["oauth"]),
          entry("github", "GitHub", ["device_code", "token"]),
        ],
        connections: [
          connection("conn_lin", "linear", "Payments"),
          connection("conn_gh", "github", "zio-314"),
        ],
        grants: [],
      };
    case "SetConnectionGrant":
      return {
        grant: { botId: "bot_iris", connectionId: "conn_not", level: "write", updatedAt: 1 },
      };
    case "StartConnectorOAuth":
      return {
        state: STATE,
        authorizeUrl: "https://linear.example/authorize",
        redirectUri: "https://api.test/oauth/callback",
        expiresAt: Date.now() + 600_000,
      };
    case "CompleteConnectorOAuth":
      return { connection: { ...connection("conn_lin", "linear", "Payments"), status: "active" } };
    default:
      throw new Error(`Unexpected ${method}`);
  }
}

const RECONNECT: ConnectorDecisionPayload = {
  title: "Linear needs you to sign in again",
  ask: "reconnect",
  connectorId: "linear",
  service: "Linear",
  connectionId: "conn_lin",
  account: "Payments",
};
const NOTION: ConnectorDecisionPayload = {
  title: "Connect Notion for Iris?",
  ask: "connect",
  connectorId: "notion",
  service: "Notion",
  why: "to read the page you linked",
};

function Conversation({ payload, live }: { payload: ConnectorDecisionPayload; live: boolean }) {
  const cards = useConnectorCards({
    service: new URL("https://sigo.example"),
    environmentId: "env",
    bot: { id: "bot_iris", name: "Iris" },
    computerName: "MacBook Pro",
    online: live,
    live,
  });
  const card = {
    id: "card",
    botId: "bot_iris",
    conversationId: "bot_iris",
    kind: "connector",
    status: "pending",
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    payload,
  } satisfies BotDecisionCardView;
  return (
    <>
      {cards.render(card, { answering: false, onNotNow })}
      {cards.sheet}
    </>
  );
}

let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  phone.online = true;
  calls.mockImplementation(answer);
  phone.openAuthSession.mockResolvedValue({ type: "cancel" });
});
afterEach(async () => act(async () => root.unmount()));

async function open(payload: ConnectorDecisionPayload, live = true) {
  root = createRoot({ textComponentTypes: ["Text", "Button"] });
  await act(async () =>
    root.render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Conversation payload={payload} live={live} />
      </QueryClientProvider>,
    ),
  );
}

const find = (testID: string) =>
  root.container.queryAll((node) => node.props.testID === `connector-card-card-${testID}`)[0];
const words = () =>
  root.container
    .queryAll((node) => node.type === "Text" || node.type === "Button")
    .map((node) => node.props.children)
    .filter((child) => typeof child === "string");

async function press(testID: string) {
  await act(async () => void find(testID)?.props.onPress());
}
async function see(text: string) {
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(words()).toContain(text);
  });
}
const sent = (method: string) =>
  calls.mock.calls.filter(([name]) => name === method).map(([, input]) => input);

it("signs in again in the system browser and leaves the card to the computer", async () => {
  phone.openAuthSession.mockResolvedValue({
    type: "success",
    url: `sigo://oauth/callback#code=one-time&state=${STATE}`,
  });
  await open(RECONNECT);
  expect(words()).toContain(
    "The sign-in for Payments expired. Iris goes on by itself once you are back.",
  );
  await press("start");
  await see("Done. Iris goes on by itself.");
  expect(sent("StartConnectorOAuth")).toEqual([
    {
      botId: "bot_iris",
      connectorId: "linear",
      reconnectConnectionId: "conn_lin",
      returnTo: "sigo://oauth/callback",
    },
  ]);
  expect(sent("CompleteConnectorOAuth")).toEqual([{ state: STATE, code: "one-time" }]);
  expect(onNotNow).not.toHaveBeenCalled();
});

it("waits while the page is open, and goes back when it is canceled", async () => {
  await open(RECONNECT);
  await press("start");
  await see("Waiting for Linear… Finish the sign-in in your browser.");
  expect(find("not-now")).toBeUndefined();
  await press("cancel");
  expect(words()).toContain("Reconnect");
  expect(onNotNow).not.toHaveBeenCalled();
});

it("says that nothing was changed when the sign-in did not work", async () => {
  phone.openAuthSession.mockResolvedValue({
    type: "success",
    url: `sigo://oauth/callback#error=access_denied&state=${STATE}`,
  });
  calls.mockImplementation((method) => {
    if (method === "CompleteConnectorOAuth")
      throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "sign_in_failed", "Refused.");
    return answer(method);
  });
  await open(RECONNECT);
  await press("start");
  await see("Not signed in. Nothing was changed.");
  expect(words()).toContain("Try again");
  await press("not-now");
  expect(onNotNow).toHaveBeenCalledOnce();
});

it("does not know whether a sign-in was saved when every reply got lost", async () => {
  phone.openAuthSession.mockResolvedValue({
    type: "success",
    url: `sigo://oauth/callback#code=one-time&state=${STATE}`,
  });
  calls.mockImplementation((method) => {
    if (method === "CompleteConnectorOAuth")
      throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "Offline");
    return answer(method);
  });
  await open(RECONNECT);
  await press("start");
  await see("MacBook Pro did not answer, so it may be done already. You can try again.");
  expect(sent("CompleteConnectorOAuth")).toHaveLength(3);
});

it("takes a token where the server has no page to sign in on", async () => {
  const wiki = {
    ...connection("conn_wiki", "mcp", ""),
    kind: "owner_added",
    displayName: "Acme wiki",
    serverUrl: "https://wiki.acme.example/mcp",
  };
  calls.mockImplementation((method) => {
    if (method === "ListConnectors")
      return { environmentId: "env", catalog: [], connections: [wiki], grants: [] };
    if (method === "AddMcpServer")
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        DOMAIN_CODES.TOKEN_REQUIRED,
        "This server takes a token.",
      );
    return answer(method);
  });
  await open({ ...RECONNECT, connectorId: "mcp", service: "Acme wiki", connectionId: "conn_wiki" });
  await press("start");
  await see("This server takes a token.");
  expect(words()).not.toContain("Try again");
  await press("use-token");
  const [sheet] = root.container.queryAll((node) => node.type === "ConnectorsSheet");
  expect(sheet?.props.start).toMatchObject({ name: "token", row: { name: "Acme wiki" } });
  expect(phone.present).toHaveBeenCalledOnce();
});

it("tells the sheet that the computer or the phone is offline", async () => {
  const unreachable = () =>
    root.container.queryAll((node) => node.type === "ConnectorsSheet")[0]?.props.unreachable;
  await open(RECONNECT, false);
  expect(unreachable()).toBe("computer_offline");
  await act(async () => root.unmount());
  phone.online = false;
  await open(RECONNECT);
  expect(unreachable()).toBe("no_connection");
});

it("opens the code of GitHub over the conversation", async () => {
  await open({
    ...RECONNECT,
    connectorId: "github",
    service: "GitHub",
    connectionId: "conn_gh",
  });
  await press("start");
  await vi.waitFor(() => expect(phone.present).toHaveBeenCalledOnce());
  const [sheet] = root.container.queryAll((node) => node.type === "ConnectorsSheet");
  expect(sheet?.props.start).toMatchObject({ name: "code", row: { name: "GitHub" } });
  expect(phone.openAuthSession).not.toHaveBeenCalled();
});

it("turns on what the computer is signed in to, with Read and write", async () => {
  await open({
    ...NOTION,
    title: "Turn on Notion for Iris?",
    ask: "turn_on",
    connectionId: "conn_not",
    account: "Payments wiki",
  });
  expect(words()).toContain(
    "Iris needs it to read the page you linked. MacBook Pro is already signed in as Payments wiki.",
  );
  await press("start");
  await see("Done. Iris goes on by itself.");
  expect(sent("SetConnectionGrant")).toEqual([
    { botId: "bot_iris", connectionId: "conn_not", level: "write" },
  ]);
});

it("signs in to the approved service from a new Bot's card", async () => {
  phone.openAuthSession.mockResolvedValue({
    type: "success",
    url: `sigo://oauth/callback#code=one-time&state=${STATE}`,
  });
  await open({
    title: "Connect Linear for Iris?",
    ask: "connect",
    connectorId: "linear",
    service: "Linear",
    proposalLevel: "read",
  });
  expect(words()).toContain("Sign in to give Iris Read only access.");
  await press("start");
  await see("Connected.");
  expect(sent("StartConnectorOAuth")).toEqual([
    { botId: "bot_iris", connectorId: "linear", returnTo: "sigo://oauth/callback" },
  ]);
  expect(sent("CompleteConnectorOAuth")).toEqual([{ state: STATE, code: "one-time" }]);
  expect(sent("SetConnectionGrant")).toEqual([]);
});

it("uses the approved level when the owner already signed in from Settings", async () => {
  calls.mockImplementation((method, input) => {
    if (method === "ListConnectors") {
      return {
        environmentId: "env",
        catalog: [entry("github", "GitHub", ["device_code", "token"])],
        connections: [{ ...connection("conn_gh", "github", "zio-314"), status: "active" }],
        grants: [],
      };
    }
    if (method === "SetConnectionGrant") return { grant: { ...input, updatedAt: 2 } };
    return answer(method);
  });
  await open({
    title: "Connect GitHub for Iris?",
    ask: "connect",
    connectorId: "github",
    service: "GitHub",
    proposalLevel: "read",
  });
  await press("start");
  await see("Connected.");
  expect(sent("SetConnectionGrant")).toEqual([
    { botId: "bot_iris", connectionId: "conn_gh", level: "read" },
  ]);
  expect(phone.openAuthSession).not.toHaveBeenCalled();
});

it("adds no service: it says where that is done, and can be put off", async () => {
  await open(NOTION);
  expect(find("start")).toBeUndefined();
  expect(words()).toContain("To connect a new service, open Sigo on your computer or on the web.");
  await press("not-now");
  expect(onNotNow).toHaveBeenCalledOnce();
});

it("waits for the computer, and says when it did not answer", async () => {
  await open(RECONNECT, false);
  expect(find("start")?.props.disabled).toBe(true);
  await act(async () => root.unmount());

  calls.mockImplementation(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "Offline");
  });
  await open(RECONNECT);
  await press("start");
  await see("MacBook Pro did not answer. Nothing was changed.");
});
