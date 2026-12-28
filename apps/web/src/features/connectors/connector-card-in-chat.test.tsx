import { botDecisionCardViewSchema, type ConnectorAsk } from "@sigo/bots/contract";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const calls = vi.fn<(method: string, input: Record<string, unknown>) => unknown>();
const rpc = createFakeRpcClient(({ method, input }) => calls(method, input));
const opened = { go: vi.fn(), close: vi.fn() };

vi.mock("../environment/environment-context.ts", () => ({
  useEnvironmentContext: () => ({ host: false, service: new URL("https://api.test") }),
}));
vi.mock("../environment/environment-api.ts", () => ({
  computerClient: () => ({ rpc, target: {} }),
  environmentKey: () => "env",
}));
vi.mock("./use-computer-facts.ts", () => ({
  useComputerFacts: () => ({ computerName: "MacBook Pro", botNames: new Map() }),
}));
vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  openTab: () => opened,
}));

const { ConnectorCardInChat } = await import("./connector-card-in-chat.tsx");
const { deliverSignInAnswer } = await import("./connector-sign-in.ts");

const IRIS = { id: "bot_iris", name: "Iris" };
const STATE = "random_part-1.aHR0cHM6Ly9zaWdvLnNo";

const LINEAR = {
  id: "conn_linear",
  environmentId: "env",
  connectorId: "linear",
  kind: "catalog",
  displayName: "Linear",
  externalAccountId: "linear:1",
  externalAccountLabel: "Payments",
  scopes: [],
  status: "reauth_required",
  updatedAt: 1,
};

function answer(method: string): unknown {
  switch (method) {
    case "ListConnectors":
      return {
        environmentId: "env",
        catalog: [
          {
            id: "linear",
            name: "Linear",
            description: "Issues",
            category: "planning",
            mark: "linear",
            serverUrl: "https://linear.example/mcp",
            signIn: ["oauth", "token"],
            ownWriteTools: [],
          },
        ],
        connections: [LINEAR],
        grants: [{ botId: IRIS.id, connectionId: LINEAR.id, level: "write", updatedAt: 1 }],
      };
    case "SetConnectionGrant":
      return {
        grant: { botId: IRIS.id, connectionId: LINEAR.id, level: "write", updatedAt: 2 },
      };
    case "StartConnectorOAuth":
      return {
        state: STATE,
        authorizeUrl: "https://linear.example/authorize",
        redirectUri: "https://api.test/oauth/callback",
        expiresAt: Date.now() + 600_000,
      };
    case "CompleteConnectorOAuth":
      return { connection: { ...LINEAR, status: "active" } };
    default:
      throw new Error(`Unexpected ${method}`);
  }
}

const onNotNow = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  calls.mockImplementation(answer);
});

function show(ask: ConnectorAsk, fields: object = {}, payload: object = {}) {
  const card = botDecisionCardViewSchema.parse({
    id: "card_1",
    botId: IRIS.id,
    conversationId: IRIS.id,
    kind: "connector",
    status: "pending",
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: {
      title: "Linear needs you",
      ask,
      connectorId: "linear",
      service: "Linear",
      connectionId: LINEAR.id,
      account: "Payments",
      ...payload,
    },
    ...fields,
  });
  if (card.kind !== "connector") throw new Error("not a connector card");
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ConnectorCardInChat
        environmentId="env"
        bot={IRIS}
        card={card}
        when="2m"
        currentDeviceLabel="This computer"
        pending={false}
        onNotNow={onNotNow}
      />
    </QueryClientProvider>,
  );
}

const callsOf = (name: string) =>
  calls.mock.calls.filter(([method]) => method === name).map(([, input]) => input);
const listed = () => waitFor(() => expect(callsOf("ListConnectors")).toHaveLength(1));
const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));
const comesBack = (answered: string) =>
  act(async () => deliverSignInAnswer(`${answered}&state=${STATE}`));

test("Reconnect waits for the browser in the card, and sends the computer no answer of its own", async () => {
  show("reconnect");
  expect(
    screen.getByText("The sign-in for Payments expired. Iris goes on by itself once you are back."),
  ).toBeVisible();
  await listed();
  await press("Reconnect");
  expect(
    await screen.findByText("Waiting for Linear… Finish the sign-in in your browser."),
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Open Linear again" })).toBeVisible();
  expect(callsOf("StartConnectorOAuth")).toMatchObject([
    { connectorId: "linear", botId: IRIS.id, reconnectConnectionId: LINEAR.id },
  ]);

  await comesBack("code=c-1");
  expect(await screen.findByText("Linear works. Iris goes on…")).toBeVisible();
  expect(onNotNow).not.toHaveBeenCalled();
});

test("Cancel ends only the sign-in, and Not now ends the wait", async () => {
  show("reconnect");
  await listed();
  await press("Reconnect");
  await press("Cancel");
  expect(await screen.findByRole("button", { name: "Reconnect" })).toBeVisible();
  expect(onNotNow).not.toHaveBeenCalled();

  await press("Not now");
  expect(onNotNow).toHaveBeenCalledOnce();
});

test.each([
  [
    "was refused",
    new DaemonRpcError(
      StatusCode.FAILED_PRECONDITION,
      DOMAIN_CODES.SIGN_IN_FAILED,
      "The sign-in was cancelled.",
    ),
    "error=access_denied",
    "Not signed in. Nothing was changed.",
  ],
  [
    "the computer did not confirm",
    new Error("offline"),
    "code=c-1",
    "MacBook Pro did not answer, so it may be done already. You can try again.",
  ],
])("a sign-in that %s says so and can be tried again", async (_, error, returned, problem) => {
  calls.mockImplementation((method) => {
    if (method === "CompleteConnectorOAuth") throw error;
    return answer(method);
  });
  show("reconnect");
  await listed();
  await press("Reconnect");
  await screen.findByRole("button", { name: "Open Linear again" });
  await comesBack(returned);
  expect(await screen.findByText(problem)).toBeVisible();
  await press("Try again");
  expect(callsOf("StartConnectorOAuth")).toHaveLength(2);
});

test("Turn on lets the Bot read and write without a sign-in", async () => {
  show("turn_on", {}, { why: "to read the issue you linked" });
  expect(
    screen.getByText(
      "Iris needs it to read the issue you linked. MacBook Pro is already signed in as Payments.",
    ),
  ).toBeVisible();
  await listed();
  await press("Turn on");
  expect(await screen.findByText("Linear works. Iris goes on…")).toBeVisible();
  expect(callsOf("SetConnectionGrant")).toMatchObject([
    { botId: IRIS.id, connectionId: LINEAR.id, level: "write" },
  ]);
  expect(callsOf("StartConnectorOAuth")).toEqual([]);
});

test("Turn on that the computer did not take can be tried again", async () => {
  calls.mockImplementation((method) => {
    if (method === "SetConnectionGrant") throw new Error("offline");
    // The computer says afterwards that the Bot still does not use it.
    if (method === "ListConnectors") return { ...Object(answer(method)), grants: [] };
    return answer(method);
  });
  show("turn_on");
  await listed();
  await press("Turn on");
  expect(await screen.findByText("MacBook Pro did not answer. Nothing was changed.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Turn on" })).toBeEnabled();
});

test("Connect signs in for the Bot", async () => {
  show("connect", {}, { connectionId: undefined, account: undefined });
  await listed();
  await press("Connect");
  await screen.findByRole("button", { name: "Open Linear again" });
  const [request] = callsOf("StartConnectorOAuth");
  expect(request).toMatchObject({ connectorId: "linear", botId: IRIS.id });
  expect(request?.["reconnectConnectionId"]).toBeUndefined();
});

test("a settled card is one line that opens it again without its buttons", async () => {
  show("reconnect", { status: "answered", answer: { decision: "done" } });
  await userEvent.click(screen.getByRole("button", { name: /^Signed in again/ }));
  expect(screen.getByRole("heading", { name: "Linear needs you" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
  expect(callsOf("ListConnectors")).toEqual([]);
});
