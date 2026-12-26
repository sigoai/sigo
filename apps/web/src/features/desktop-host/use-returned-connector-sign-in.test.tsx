import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

const unary = vi.fn();
const leaveApp = vi.fn();
const toast = { success: vi.fn(), error: vi.fn() };

vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  leaveApp: (href: string) => leaveApp(href),
}));
vi.mock("../environment/environment-api.ts", () => ({
  environmentClient: (target: unknown) => ({ rpc: { unary }, target }),
  environmentKey: () => "local:env",
}));
vi.mock("../../ui/index.ts", () => ({ toast }));

const { beginConnectorSignIn } = await import("../connectors/connector-sign-in.ts");
const { useReturnedConnectorSignIn } = await import("./use-returned-connector-sign-in.ts");

const state = "random_part-1.c2guc2lnby5kZXNrdG9w";

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});

test("Desktop finishes the sign-in that came back from the system browser, once", async () => {
  unary.mockResolvedValueOnce({
    state,
    authorizeUrl: "https://mcp.linear.app/authorize",
    redirectUri: "https://api.test/oauth/callback",
    expiresAt: 1,
  });
  const signIn = { environmentId: "env", botId: "bot_1", connectorId: "linear", name: "Linear" };
  await beginConnectorSignIn({ unary } as never, signIn, true);
  expect(unary.mock.calls[0]?.[1]).toMatchObject({
    returnTo: "sh.sigo.desktop://oauth/callback",
  });

  let deliver: (answer: string) => void = () => undefined;
  const host = {
    onConnectorSignInReturned(listener: (answer: string) => void) {
      deliver = listener;
      return () => undefined;
    },
  };
  renderHook(() => useReturnedConnectorSignIn(host), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>
    ),
  });
  unary.mockClear();
  deliver("code=stolen&state=somebody-elses-state");
  expect(unary).not.toHaveBeenCalled();

  unary.mockRejectedValueOnce(new Error("offline"));
  deliver(`code=c-1&state=${state}`);
  deliver(`code=c-1&state=${state}`);
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(toast.error.mock.calls[0]?.[0]).toMatch(/^Linear is not connected\. .*try again\.$/);
  expect(unary).toHaveBeenCalledTimes(1);
  expect(unary.mock.calls[0]?.[1]).toEqual({ state, code: "c-1" });
});
