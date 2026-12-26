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
  // jsdom would really close its window.
  closeOwnTab: () => undefined,
  takeHashFragment: () => fragment,
}));
vi.mock("../environment/environment-context.ts", () => ({
  resolveEnvironmentSession: () => ({ client: { rpc: { unary } } }),
}));

const { awaitSignInAnswer, leaveForSignIn } = await import("./connector-sign-in.ts");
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

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});

/** The browser had only this tab, so the sign-in page opened in it. */
function leftFromThisTab() {
  leaveForSignIn(signIn, {
    state,
    authorizeUrl: "https://mcp.linear.app/authorize?x=1",
    redirectUri: "https://api.test/oauth/callback",
    expiresAt: 1,
  });
  leaveApp.mockClear();
}

function open(answer: string) {
  fragment = answer;
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <OAuthCallbackPage />
    </QueryClientProvider>,
  );
}

test("the answer goes to the computer and the browser back to the Bot", async () => {
  leftFromThisTab();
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

test("a cancelled sign-in says so and starts again from here", async () => {
  leftFromThisTab();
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

test("the tab that started the sign-in gets the answer", async () => {
  const onAnswer = vi.fn();
  awaitSignInAnswer(state, onAnswer);
  open(`#code=c-1&state=${state}`);
  expect(await screen.findByRole("heading", { name: "Go back to Sigo" })).toBeVisible();
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ state, code: "c-1" });
  expect(unary).not.toHaveBeenCalled();
});

test("a code that no tab asked for reaches no computer", async () => {
  leftFromThisTab();
  open("#code=stolen&state=somebody-elses-state");
  expect(
    await screen.findByRole("heading", { name: "This sign-in has ended" }, { timeout: 5_000 }),
  ).toBeVisible();
  expect(unary).not.toHaveBeenCalled();
});
