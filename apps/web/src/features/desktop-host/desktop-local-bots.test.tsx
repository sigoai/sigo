import { accountQueryKeys } from "@sigo/accounts/headless";
import {
  AccountTokenStatus,
  decodeWebToNative,
  encodeNativeToWeb,
  type DesktopBridgeTransport,
  type NativeToWebInit,
} from "@sigo/desktop-bridge";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { createDesktopHost } from "./desktop-host.ts";

// The Bots of this computer are on this computer: their page opens whatever the Service does.

const SERVICE = "https://api.sigo.test";
const BOT = "/?bot=bot_123456abcdef&env=env-local";
const UNREACHABLE = "Could not reach the account service. Please try again later.";

afterEach(() => vi.unstubAllGlobals());

/** The real routes of the page in Desktop. Native answers a request for a token with `token`. */
function renderDesktop(
  token: () => NativeToWebInit["payload"] | undefined,
  service: typeof fetch = () => new Promise(() => undefined),
) {
  vi.stubGlobal("fetch", vi.fn(service));
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const deliver = (message: NativeToWebInit) => {
    for (const listener of listeners) listener(encodeNativeToWeb(message));
  };
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: SERVICE,
    send(bytes) {
      const { requestId, payload } = decodeWebToNative(bytes);
      if (payload.case !== "requestAccountToken") return;
      const answer = token();
      if (answer) queueMicrotask(() => deliver({ requestId, payload: answer }));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const desktopHost = createDesktopHost(transport);
  onTestFinished(() => desktopHost.dispose());
  const queryClient = createTestQueryClient();
  const history = createMemoryHistory({ initialEntries: ["/"] });
  render(<RouterProvider router={createAppRouter({ queryClient, desktopHost }, history)} />);
  let request = 0;
  return {
    queryClient,
    open: (tabId: string, route: string) =>
      act(async () =>
        deliver({
          requestId: String((request += 1)),
          payload: {
            case: "navigateWebSurface",
            value: { tabId, route, activate: true, peek: false },
          },
        }),
      ),
  };
}

const signedIn = (): NativeToWebInit["payload"] => ({
  case: "accountToken",
  value: {
    status: AccountTokenStatus.AUTHENTICATED,
    serviceOrigin: SERVICE,
    token: "jwt",
    expiresAtMs: BigInt(Date.now() + 900_000),
    accountId: "u1",
  },
});

const botPage = () => document.querySelector('[data-slot="desktop-bot-surface"]');

function sessionRequests() {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input]) => new Request(input).url.endsWith("/api/auth/get-session"))
    .length;
}

test("the initial Desktop tab stays empty after the shell prefetch fails", async () => {
  const desktop = renderDesktop(signedIn, () => Promise.reject(new TypeError("offline")));
  await waitFor(() =>
    expect(desktop.queryClient.getQueryState(accountQueryKeys.session(SERVICE))?.status).toBe(
      "error",
    ),
  );
  await waitFor(() => {
    const tab = document.querySelector('[data-slot="desktop-web-tab"][data-route="/"]');
    expect(tab).toBeEmptyDOMElement();
  });
  expect(sessionRequests()).toBe(1);
  expect(screen.queryByText(UNREACHABLE)).toBeNull();
});

test("a Bot opens while the Service never answers", async () => {
  const desktop = renderDesktop(signedIn);
  await desktop.open("bot", BOT);
  await waitFor(() => expect(botPage()).not.toBeNull());
  expect(desktop.queryClient.getQueryData(accountQueryKeys.session(SERVICE))).toBeUndefined();
});

test("a Bot opens while native has no token to give yet", async () => {
  const desktop = renderDesktop(() => undefined);
  await desktop.open("bot", BOT);
  await waitFor(() => expect(botPage()).not.toBeNull());
});

test("an unreachable Service fails the page of the account alone, and Retry asks it again", async () => {
  const desktop = renderDesktop(signedIn, () => Promise.reject(new TypeError("offline")));
  await desktop.open("workspaces", "/?workspaces=open");
  expect(await screen.findByText(UNREACHABLE)).toBeVisible();

  await desktop.open("bot", BOT);
  await waitFor(() => expect(botPage()).not.toBeNull());
  await desktop.open("workspaces", "/?workspaces=open");
  expect(await screen.findByText(UNREACHABLE)).toBeVisible();
  expect(botPage()).not.toBeNull();

  const asked = sessionRequests();
  expect(asked).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(sessionRequests()).toBeGreaterThan(asked));
});

test("native without an account asks to sign in, also in the tab of a Bot", async () => {
  const desktop = renderDesktop(() => ({
    case: "accountToken",
    value: {
      status: AccountTokenStatus.SIGNED_OUT,
      serviceOrigin: SERVICE,
      token: "",
      expiresAtMs: 0n,
      accountId: "",
    },
  }));
  await desktop.open("bot", BOT);
  expect(await screen.findByText("Sign in from Sigo Desktop to continue")).toBeVisible();
  expect(botPage()).toBeNull();
});
