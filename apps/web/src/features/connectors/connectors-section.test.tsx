import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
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
  useComputerFacts: () => ({
    computerName: "MacBook Pro",
    botNames: new Map([["bot_nova", "Nova"]]),
  }),
}));
vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  openTab: () => opened,
}));

const { ConnectorsSection } = await import("./connectors-section.tsx");
const { deliverSignInAnswer } = await import("./connector-sign-in.ts");

const IRIS = { id: "bot_iris", name: "Iris" };
const STATE = "random_part-1.aHR0cHM6Ly9zaWdvLnNo";

const entry = (id: string, name: string, category: string, signIn: string[]) => ({
  id,
  name,
  description: `About ${name}`,
  category,
  mark: id,
  serverUrl: `https://${id}.example/mcp`,
  signIn,
  ownWriteTools: [],
});

const connection = (id: string, connectorId: string, account: string, status = "active") => ({
  id,
  environmentId: "env",
  connectorId,
  kind: "catalog",
  displayName: account,
  externalAccountId: account,
  externalAccountLabel: account,
  scopes: [],
  status,
  updatedAt: 1,
});

/** The computer: what it lists, changed by the calls as the Host daemon does. */
let computer: {
  connections: ReturnType<typeof connection>[];
  grants: { botId: string; connectionId: string; level: string; updatedAt: number }[];
};
const grant = (botId: string, connectionId: string, level: string) => ({
  botId,
  connectionId,
  level,
  updatedAt: 1,
});

function answer(method: string, input: Record<string, unknown>): unknown {
  switch (method) {
    case "ListConnectors":
      return {
        environmentId: "env",
        catalog: [
          entry("github", "GitHub", "development", ["token"]),
          entry("linear", "Linear", "planning", ["oauth", "token"]),
        ],
        ...computer,
      };
    case "SetConnectionGrant": {
      const { botId, connectionId, level } = input as Record<string, string>;
      const next = grant(botId ?? "", connectionId ?? "", level ?? "");
      const of = (id: string) => computer.connections.find((item) => item.id === id)?.connectorId;
      computer.grants = computer.grants
        .filter((item) => item.botId !== botId || item.connectionId !== connectionId)
        .map((item) =>
          item.botId === botId && level !== "off" && of(item.connectionId) === of(next.connectionId)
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
    case "CompleteConnectorOAuth": {
      const made = connection("conn_new", "linear", "Payments");
      computer.connections = [...computer.connections, made];
      computer.grants = [...computer.grants, grant(IRIS.id, "conn_new", "write")];
      return { connection: made, grant: computer.grants.at(-1) };
    }
    default:
      throw new Error(`Unexpected ${method}`);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.mockImplementation(answer);
  computer = {
    connections: [
      connection("conn_own", "github", "zio-314"),
      connection("conn_work", "github", "acme-bot"),
    ],
    grants: [grant(IRIS.id, "conn_own", "write"), grant("bot_nova", "conn_work", "read")],
  };
});

function open(props: Partial<Parameters<typeof ConnectorsSection>[0]> = {}) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ConnectorsSection environmentId="env" bot={IRIS} onTryAgain={vi.fn()} {...props} />
    </QueryClientProvider>,
  );
}

const callsOf = (name: string) =>
  calls.mock.calls.filter(([method]) => method === name).map(([, input]) => input);

test("the level changes at once and goes to the computer", async () => {
  open();
  const level = await screen.findByRole("button", {
    name: "What Iris may do with GitHub: Read and write",
  });
  await userEvent.click(level);
  await userEvent.click(screen.getByRole("menuitemradio", { name: /^Read only/ }));
  expect(
    await screen.findByRole("button", { name: "What Iris may do with GitHub: Read only" }),
  ).toBeVisible();
  expect(callsOf("SetConnectionGrant")).toMatchObject([
    { botId: IRIS.id, connectionId: "conn_own", level: "read" },
  ]);
});

test("Turn off keeps the row with Undo, which gives the old level back", async () => {
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^What Iris may do/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: /^Turn off/ }));
  expect(await screen.findByRole("group", { name: "GitHub, zio-314, Off" })).toBeVisible();
  expect(screen.getByText("Only for Iris. The sign-in stays on MacBook Pro.")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Undo GitHub" }));
  expect(await screen.findByRole("group", { name: "GitHub, zio-314, Connected" })).toBeVisible();
  await waitFor(() =>
    expect(callsOf("SetConnectionGrant").map((input) => input["level"])).toEqual(["off", "write"]),
  );
});

test("a change that the computer refuses is taken back and says so on its row", async () => {
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^What Iris may do/ }));
  calls.mockImplementation((method, input) => {
    if (method === "SetConnectionGrant") throw new Error("offline");
    return answer(method, input);
  });
  await userEvent.click(screen.getByRole("menuitem", { name: /^Turn off/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Not changed: MacBook Pro/);
  expect(screen.getByRole("group", { name: "GitHub, zio-314, Connected" })).toBeVisible();
});

test("another account of the computer is turned on without a sign-in and takes the place of the first", async () => {
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Add a connector" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a connector" });
  const known = within(dialog).getByRole("region", { name: "Already on MacBook Pro" });
  expect(known).toHaveTextContent("acme-bot · used by Nova");
  await userEvent.click(within(known).getByRole("button", { name: "Turn on GitHub" }));

  const row = await screen.findByRole("group", { name: "GitHub, acme-bot, Connected" });
  expect(row).toHaveTextContent("It takes the place of zio-314, which is off now.");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(callsOf("StartConnectorOAuth")).toEqual([]);

  await userEvent.click(within(row).getByRole("button", { name: "Undo GitHub" }));
  expect(await screen.findByRole("group", { name: "GitHub, zio-314, Connected" })).toBeVisible();
});

test("a sign-in in the browser closes the dialog by itself and lights the new row", async () => {
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Add a connector" }));
  await userEvent.type(await screen.findByLabelText("Search services"), "lin");
  await userEvent.click(screen.getByRole("button", { name: "Connect Linear" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect Linear" });
  await waitFor(() => expect(opened.go).toHaveBeenCalledWith("https://linear.example/authorize"));
  expect(dialog).toHaveTextContent("Waiting for Linear…");
  expect(callsOf("StartConnectorOAuth")).toMatchObject([{ connectorId: "linear", botId: IRIS.id }]);

  deliverSignInAnswer(`code=c-1&state=${STATE}`);
  expect(await screen.findByRole("group", { name: "Linear, Payments, Connected" })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Linear is connected. Iris can use it.")).toBeInTheDocument();
});

test("a cancelled sign-in changes nothing and can be tried again", async () => {
  calls.mockImplementation((method, input) => {
    if (method === "CompleteConnectorOAuth")
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        DOMAIN_CODES.SIGN_IN_FAILED,
        "The sign-in was cancelled.",
      );
    return answer(method, input);
  });
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Add a connector" }));
  await userEvent.click(await screen.findByRole("button", { name: "Connect Linear" }));
  await screen.findByText("Waiting for Linear…");
  deliverSignInAnswer(`error=access_denied&state=${STATE}`);

  expect(await screen.findByRole("dialog", { name: "Linear is not connected" })).toHaveTextContent(
    "The sign-in was cancelled. Nothing was changed.",
  );
  await userEvent.click(screen.getByRole("button", { name: /^Try again/ }));
  expect(await screen.findByText("Waiting for Linear…")).toBeVisible();
  expect(callsOf("StartConnectorOAuth")).toHaveLength(2);

  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  // An answer that comes after that belongs to nothing.
  deliverSignInAnswer(`code=late&state=${STATE}`);
  expect(callsOf("CompleteConnectorOAuth")).toHaveLength(1);
});

test("a rejected token says why under its field", async () => {
  computer.connections = [connection("conn_own", "github", "zio-314", "reauth_required")];
  calls.mockImplementation((method, input) => {
    if (method === "ConnectConnectorToken")
      throw new DaemonRpcError(StatusCode.UNAUTHENTICATED, DOMAIN_CODES.AUTH_FAILED, "401");
    return answer(method, input);
  });
  open();
  expect(await screen.findByText("Sign-in expired")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Reconnect GitHub" }));
  await userEvent.type(await screen.findByLabelText("Token"), "wrong{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("GitHub did not accept this token.");
  expect(callsOf("ConnectConnectorToken")).toMatchObject([
    { token: "wrong", reconnectConnectionId: "conn_own" },
  ]);
});

test("an offline computer shows what was read last, says why, and locks the rows", async () => {
  const client = createTestQueryClient();
  const onTryAgain = vi.fn();
  const section = (offlineComputer?: string) => (
    <QueryClientProvider client={client}>
      <ConnectorsSection
        environmentId="env"
        bot={IRIS}
        offlineComputer={offlineComputer}
        onTryAgain={onTryAgain}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(section());
  await screen.findByRole("group", { name: "GitHub, zio-314, Connected" });
  rerender(section("Mac mini"));

  expect(screen.getByRole("group", { name: "GitHub, zio-314, Computer offline" })).toBeVisible();
  expect(screen.getByText("Mac mini is offline")).toBeVisible();
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Try again"]);
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onTryAgain).toHaveBeenCalledOnce();
});
