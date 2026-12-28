import {
  decodeWebToNative,
  encodeNativeToWeb,
  RightPanelState,
  type DesktopBridgeTransport,
  type NativeToWebInit,
} from "@sigo/desktop-bridge";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, onTestFinished, test } from "vitest";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { createDesktopHost } from "./desktop-host.ts";
import { DesktopHostSurface } from "./desktop-web-tab-pool.tsx";
import { DesktopHostContext } from "./use-desktop-host.ts";

const SERVICE = new URL("https://api.sigo.test");

function renderSurface(account: { readonly name: string } | null = { name: "Ada" }) {
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const panelReports: { tabId: string; state: RightPanelState }[] = [];
  const routes: string[] = [];
  const signInReasons: string[] = [];
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: SERVICE.origin,
    send(bytes) {
      const { payload } = decodeWebToNative(bytes);
      if (payload.case === "reportWebRoute") routes.push(payload.value.route);
      if (payload.case === "requestNativeSignIn") signInReasons.push(payload.value.reason);
      if (payload.case !== "reportRightPanel") return;
      const { tabId, state } = payload.value;
      panelReports.push({ tabId, state });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const desktopHost = createDesktopHost(transport);
  onTestFinished(() => desktopHost.dispose());
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountEnvironmentsQuery(SERVICE, desktopHost).queryKey, {
    environments: [],
    quota: 10,
  });
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => (
          <QueryClientProvider client={queryClient}>
            <DesktopHostContext value={desktopHost}>
              <DesktopHostSurface desktopHost={desktopHost} service={SERVICE} account={account} />
            </DesktopHostContext>
          </QueryClientProvider>
        ),
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const { history } = router;
  render(<RouterProvider router={router as never} />);
  const deliver = (message: NativeToWebInit) =>
    act(async () => {
      for (const listener of listeners) listener(encodeNativeToWeb(message));
    });
  let request = 0;
  return {
    desktopHost,
    panelReports,
    signInReasons,
    history,
    /** Routes that native heard of, oldest first. */
    routes,
    /** Native answers that nobody is signed in. */
    signedOut: () =>
      deliver({
        requestId: "",
        payload: {
          case: "sessionCleared",
          value: { serviceOrigin: SERVICE.origin, reason: "signed_out" },
        },
      }),
    open: (tabId: string, route: string) =>
      deliver({
        requestId: String((request += 1)),
        payload: {
          case: "navigateWebSurface",
          value: { tabId, route, activate: true, peek: false },
        },
      }),
    routeOf: (tabId: string) =>
      desktopHost.getTabPool().tabs.find((tab) => tab.tabId === tabId)?.route,
  };
}

test("New Bot keeps its draft while its tab is hidden, and closing it shows My computers", async () => {
  const surface = renderSurface();
  await screen.findByRole("heading", { name: "My computers" });

  await surface.open("bot:new", "/?bot=new&env=env-local");
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Nova" },
  });

  await surface.open("other", "/?bot=bot_123456abcdef&env=env-local");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(surface.routeOf("bot:new")).toBe("/?bot=new&env=env-local");

  await surface.open("bot:new", "/?bot=new&env=env-local");
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveProperty("value", "Nova");

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(surface.routeOf("bot:new")).toBe("/");
  expect(surface.routeOf("other")).toBe("/?bot=bot_123456abcdef&env=env-local");
});

test("Signed out, the pages of a Bot open and a page of the account offers to sign in", async () => {
  const surface = renderSurface(null);
  await surface.signedOut();
  await surface.open("bot", "/?bot=bot_123456abcdef&env=env-local");
  await waitFor(() =>
    expect(document.querySelector('[data-slot="desktop-bot-surface"]')).not.toBeNull(),
  );

  await surface.open("bot:new", "/?bot=new&env=env-local");
  expect(await screen.findByRole("textbox", { name: "Name" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Sign in in Desktop" })).toBeNull();

  await surface.open("workspaces", "/?workspaces=list");
  const page = await screen.findByRole("region", { name: "One place for your team’s work" });
  expect(page).toHaveTextContent("Sign in to see your Workspaces.");
  expect(page.closest('[data-slot="desktop-page-card"]')).not.toBeNull();
  // Only the person starts a sign-in.
  expect(surface.signInReasons).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(surface.signInReasons).toEqual(["user_action"]);
});

test("Workspaces load without asking to sign in until native says that nobody is", async () => {
  const surface = renderSurface(null);
  await surface.open("workspaces", "/?workspaces=list");
  expect(await screen.findByRole("region", { name: "Loading Workspaces" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  await surface.signedOut();
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeDefined();
});

test("My computers is on one card, and a Bot page draws its own", async () => {
  const surface = renderSurface();
  const heading = await screen.findByRole("heading", { name: "My computers" });
  expect(heading.closest('[data-slot="desktop-page-card"]')).not.toBeNull();
  expect(document.querySelectorAll('[data-slot="desktop-page-card"]')).toHaveLength(1);

  await surface.open("bot", "/?bot=bot_123456abcdef&env=env-local");
  const bot = await waitFor(() => {
    const found = document.querySelector('[data-slot="desktop-bot-surface"]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(bot.closest('[data-slot="desktop-page-card"]')).toBeNull();
});

test("A Bot page says once what it has at its right edge, however often its tab is drawn", async () => {
  const surface = renderSurface();
  await surface.open("bot", "/?bot=bot_123456abcdef&env=env-local");
  const once = [{ tabId: "bot", state: RightPanelState.BOT_HOME_CLOSED }];
  await waitFor(() => expect(surface.panelReports).toEqual(once));

  await surface.open("other", "/");
  await surface.open("bot", "/?bot=bot_123456abcdef&env=env-local");
  expect(surface.panelReports).toEqual(once);
});

test("a page that asks for Settings tells native and stays where it is", async () => {
  const surface = renderSurface();
  const bot = "/?bot=bot_123456abcdef&env=env-local";
  await surface.open("bot", bot);
  act(() => surface.history.push(`${bot}&settings=connectors`));
  expect(surface.routes).toContain(`${bot}&settings=connectors`);
  expect(surface.routeOf("bot")).toBe(bot);
  expect(surface.history.location.href).toBe(bot);
});

test("The card of a Task stays open while others open after it, and only the one in front is shown", async () => {
  const surface = renderSurface();
  const cardOf = (task: string) => `/?bot=bot_123456abcdef&env=env-local&task=${task}`;
  await surface.open("bot", "/?bot=bot_123456abcdef&env=env-local");
  for (const task of ["first", "second"]) {
    await surface.open(`task:${task}`, cardOf(task));
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  }
  // A dialog that takes a change of the route for a reason to close does so after it is drawn.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(surface.routeOf("task:first")).toBe(cardOf("first"));
  expect(surface.routeOf("task:second")).toBe(cardOf("second"));
});
