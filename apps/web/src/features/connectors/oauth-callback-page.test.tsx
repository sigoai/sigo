import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const unary = vi.fn();
const navigate = vi.fn();
const leaveApp = vi.fn();
let fragment = "";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  leaveApp: (href: string) => leaveApp(href),
  takeHashFragment: () => fragment,
}));
vi.mock("../environment/environment-context.ts", () => ({
  resolveEnvironmentSession: () => ({ client: { rpc: { unary } } }),
}));

const { addServerOrSignIn, beginConnectorSignIn } = await import("./connector-sign-in.ts");
const { OAuthCallbackPage } = await import("./oauth-callback-page.tsx");

const state = "random_part-1.aHR0cHM6Ly9zaWdvLnNo";
const signIn = {
  service: "https://api.test",
  environmentId: "env",
  botId: "bot_1",
  connectorId: "linear",
  name: "Linear",
};
const toBot = {
  to: "/computers/$environmentId/bots/$botId",
  params: { environmentId: "env", botId: "bot_1" },
  search: { service: "https://api.test" },
  replace: true,
};

beforeEach(async () => {
  vi.clearAllMocks();
  sessionStorage.clear();
  unary.mockResolvedValue({
    state,
    authorizeUrl: "https://mcp.linear.app/authorize?x=1",
    redirectUri: "https://api.test/oauth/callback",
    expiresAt: 1,
  });
  await beginConnectorSignIn({ unary } as never, signIn, false);
  unary.mockReset();
  leaveApp.mockClear();
});

function open(answer: string) {
  fragment = answer;
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <OAuthCallbackPage />
    </QueryClientProvider>,
  );
}

test("the answer goes to the computer and the browser back to the Bot", async () => {
  unary.mockResolvedValue({
    connection: {
      id: "conn_1",
      environmentId: "env",
      connectorId: "linear",
      kind: "catalog",
      displayName: "Linear",
      externalAccountId: "",
      externalAccountLabel: "",
      scopes: ["read"],
      status: "active",
      updatedAt: 1,
    },
  });
  open(`#code=c-1&state=${state}&iss=https%3A%2F%2Fmcp.linear.app`);
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(toBot));
  expect(unary).toHaveBeenCalledTimes(1);
  expect(unary.mock.calls[0]?.[1]).toEqual({
    state,
    code: "c-1",
    issuer: "https://mcp.linear.app",
  });
});

test("a server that was added by its address is tried again by its address", async () => {
  sessionStorage.clear();
  const page = {
    state,
    authorizeUrl: "https://login.example/authorize?x=1",
    redirectUri: "https://api.test/oauth/callback",
    expiresAt: 1,
  };
  const serverUrl = "https://wiki.example/mcp";
  unary.mockResolvedValue({ outcome: { case: "signIn", value: page } });
  const { service, environmentId, botId } = signIn;
  const server = { service, environmentId, botId, name: "wiki.example", serverUrl };
  await addServerOrSignIn({ unary } as never, server, false);
  expect(leaveApp).toHaveBeenCalledWith(page.authorizeUrl);

  unary.mockRejectedValueOnce(
    new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.SIGN_IN_FAILED, "Cancelled."),
  );
  open(`#error=access_denied&state=${state}`);
  await screen.findByRole("heading", { name: "wiki.example is not connected" });
  unary.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await vi.waitFor(() => expect(leaveApp).toHaveBeenCalledTimes(2));
  expect(unary.mock.calls[0]?.[1]).toMatchObject({ serverUrl, signIn: { case: "discover" } });
});

test("a cancelled sign-in says so and starts again from here", async () => {
  unary.mockRejectedValue(
    new DaemonRpcError(
      StatusCode.FAILED_PRECONDITION,
      DOMAIN_CODES.SIGN_IN_FAILED,
      "The sign-in was cancelled. Nothing was changed.",
    ),
  );
  open(`#error=access_denied&state=${state}`);
  expect(await screen.findByRole("heading", { name: "Linear is not connected" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("The sign-in was cancelled.");
  expect(navigate).not.toHaveBeenCalled();

  unary.mockResolvedValue({
    state: `${state}2`,
    authorizeUrl: "https://mcp.linear.app/authorize?x=2",
    redirectUri: "https://api.test/oauth/callback",
    expiresAt: 1,
  });
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await vi.waitFor(() =>
    expect(leaveApp).toHaveBeenCalledWith("https://mcp.linear.app/authorize?x=2"),
  );
});

test("a code that this tab did not ask for reaches no computer", () => {
  open("#code=stolen&state=somebody-elses-state");
  expect(screen.getByRole("heading", { name: "This sign-in has ended" })).toBeVisible();
  expect(unary).not.toHaveBeenCalled();
});
