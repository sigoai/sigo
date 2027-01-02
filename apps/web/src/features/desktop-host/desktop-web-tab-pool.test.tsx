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

import { accountEnvironmentsQuery, accountSessionQuery } from "../account/account-session.ts";
import { createDesktopHost } from "./desktop-host.ts";
import { DesktopHostSurface } from "./desktop-web-tab-pool.tsx";
import { DesktopHostContext } from "./use-desktop-host.ts";

const SERVICE = new URL("https://api.sigo.test");

function renderSurface() {
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const panelReports: { tabId: string; state: RightPanelState }[] = [];
  const routes: string[] = [];
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: SERVICE.origin,
    send(bytes) {
      const { payload } = decodeWebToNative(bytes);
      if (payload.case === "reportWebRoute") routes.push(payload.value.route);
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
  queryClient.setQueryData(accountSessionQuery(SERVICE, desktopHost).queryKey, {
    user: { id: "u1", name: "Ada", email: "ada@example.com" },
    session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <DesktopHostContext value={desktopHost}>
          <DesktopHostSurface desktopHost={desktopHost} service={SERVICE} />
        </DesktopHostContext>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/" }),
      createRoute({ getParentRoute: () => rootRoute, path: "/login" }),
      createRoute({ getParentRoute: () => rootRoute, path: "$" }),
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
    history,
    /** Routes that native heard of, oldest first. */
    routes,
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

test("New Bot keeps its draft while its tab is hidden, and closing it returns to an empty tab", async () => {
  const surface = renderSurface();

  await surface.open("bot:new", "/computers/env-local/bots/new");
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Nova" },
  });

  await surface.open("other", "/computers/env-local/bots/bot_123456abcdef");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(surface.routeOf("bot:new")).toBe("/computers/env-local/bots/new");

  await surface.open("bot:new", "/computers/env-local/bots/new");
  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveProperty("value", "Nova");

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(surface.routeOf("bot:new")).toBe("/");
  expect(surface.routeOf("other")).toBe("/computers/env-local/bots/bot_123456abcdef");
});

test("The initial tab is empty, and a Bot page draws its own card", async () => {
  const surface = renderSurface();
  const tab = await waitFor(() => {
    const active = document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]');
    expect(active).not.toBeNull();
    return active!;
  });
  expect(tab).toBeEmptyDOMElement();

  await surface.open("bot", "/computers/env-local/bots/bot_123456abcdef");
  const bot = await waitFor(() => {
    const found = document.querySelector('[data-slot="desktop-bot-surface"]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(bot.closest('[data-slot="desktop-page-card"]')).toBeNull();
});

test("A Bot page says once what it has at its right edge, however often its tab is drawn", async () => {
  const surface = renderSurface();
  await surface.open("bot", "/computers/env-local/bots/bot_123456abcdef");
  const once = [{ tabId: "bot", state: RightPanelState.BOT_HOME_CLOSED }];
  await waitFor(() => expect(surface.panelReports).toEqual(once));

  await surface.open("other", "/");
  await surface.open("bot", "/computers/env-local/bots/bot_123456abcdef");
  expect(surface.panelReports).toEqual(once);
});

test("a page that asks for Settings tells native and stays where it is", async () => {
  const surface = renderSurface();
  const bot = "/computers/env-local/bots/bot_123456abcdef";
  await surface.open("bot", bot);
  act(() => surface.history.push(`${bot}?settings=connectors`));
  expect(surface.routes).toContain(`${bot}?settings=connectors`);
  expect(surface.routeOf("bot")).toBe(bot);
  expect(surface.history.location.href).toBe(bot);
});

test("The card of a Task stays open while others open after it, and only the one in front is shown", async () => {
  const surface = renderSurface();
  const cardOf = (task: string) => `/computers/env-local/bots/bot_123456abcdef/tasks/${task}`;
  await surface.open("bot", "/computers/env-local/bots/bot_123456abcdef");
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

test("a page that leads to a native place or to a page of the browser keeps its tab", async () => {
  const surface = renderSurface();
  const bot = "/computers/env-local/bots/bot_123456abcdef";
  await surface.open("bot", bot);
  for (const place of [
    "/computers/env-local",
    "/computers/env-local/terminals/core/t-1",
    "/login",
  ]) {
    act(() => surface.history.push(place));
    expect(surface.routeOf("bot")).toBe(bot);
  }
  act(() => surface.history.push(`${bot}?conversation=side_1`));
  expect(surface.routeOf("bot")).toBe(`${bot}?conversation=side_1`);
  await waitFor(() => expect(surface.routes.at(-1)).toBe(`${bot}?conversation=side_1`));
});
