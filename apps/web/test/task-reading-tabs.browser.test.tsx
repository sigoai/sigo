import { commentsCollectionDescriptor } from "@sigo/comments/client";
import { subjectUpdatesCollectionDescriptor } from "@sigo/comments/client";
import {
  encodeNativeToWeb,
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
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import {
  accountEnvironmentsQuery,
  accountSessionQuery,
} from "../src/features/account/account-session.ts";
import { createDesktopHost } from "../src/features/desktop-host/desktop-host.ts";
import { DesktopHostSurface } from "../src/features/desktop-host/desktop-web-tab-pool.tsx";
import { DesktopHostContext } from "../src/features/desktop-host/use-desktop-host.ts";
import { NOW, makeComment, makeUpdate } from "../src/features/tasks/task-list-test-fixture.tsx";
import { TASK, taskPage } from "./task-activity-fixture.tsx";

import "../src/styles.css";

// A Task in a tab of the Desktop app that stands behind another (ADR-0087): the real tab pool, which keeps
// every tab mounted at its full size, around a Task that needs no Service.

const shown = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("../src/features/workspaces/workspaces-view.tsx", () => ({
  WorkspacesView: () => shown.page as ReactNode,
}));

afterEach(cleanup);

const SERVICE = new URL("https://api.sigo.test");

async function openPool() {
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: SERVICE.origin,
    send: () => undefined,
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
      createRoute({ getParentRoute: () => rootRoute, path: "$" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);
  await waitFor(() =>
    expect(document.querySelector('[data-slot="desktop-web-tab"]')).not.toBeNull(),
  );
  let request = 0;
  return (tabId: string, route: string) =>
    act(async () => {
      const message: NativeToWebInit = {
        requestId: String((request += 1)),
        payload: {
          case: "navigateWebSurface",
          value: { tabId, route, activate: true, peek: false },
        },
      };
      for (const listener of listeners) listener(encodeNativeToWeb(message));
    });
}

const TASK_ROUTE = "/payments/tasks/PAY-1";

async function openTaskTab() {
  const props = { synced: true, height: 500 };
  const comments = Array.from({ length: 12 }, (_, index) =>
    makeComment({
      id: `c-${index}`,
      body: index === 0 ? "Said before." : `Note ${index}.`,
      createdAt: NOW - (20 - index) * 60_000,
    }),
  );
  const { session, page } = await taskPage(comments, props);
  shown.page = page(props);
  const open = await openPool();
  await open("task", TASK_ROUTE);
  await screen.findByText("Said before.");
  const reply = makeComment({
    id: "new",
    threadId: "c-11",
    body: "Said behind.",
    createdAt: NOW - 60_000,
  });
  const updates = session.getCollection(subjectUpdatesCollectionDescriptor);
  return {
    open,
    isUnread: () => updates.list().length > 0,
    say: () =>
      act(async () => {
        session
          .getPartition(TASK.id)
          .getCollection(commentsCollectionDescriptor)
          .applyOptimisticUpsert("said", reply);
        updates.applyOptimisticUpsert(
          "news",
          makeUpdate({
            id: TASK.id,
            firstCommentId: reply.id,
            through: 9,
            waiting: { reason: "mention", since: 1 },
          }),
        );
      }),
  };
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
const line = () => screen.queryByRole("separator", { name: "New since you were here" });

test("a Task in a tab behind another stays unread until its tab is in front again", async () => {
  const task = await openTaskTab();
  await task.open("other", "/computers/env-local/bots/bot_123456abcdef");
  const tab = document.querySelector<HTMLElement>("[data-tab-id='task']");
  // It has its full size, and the document is on the screen: neither says that nobody sees it.
  expect(tab?.getBoundingClientRect().height).toBeGreaterThan(400);
  expect(document.visibilityState).toBe("visible");
  await task.say();
  await settle();
  expect(task.isUnread()).toBe(true);
  expect(tab?.querySelector("[role='separator']")).toBeNull();

  await task.open("task", TASK_ROUTE);
  await waitFor(() => expect(task.isUnread()).toBe(false));
  // The page is where the person left it, and says what came and where it is.
  expect(line()?.nextElementSibling).toBe(screen.getByText("Said behind.").closest("article"));
  expect(tab?.querySelector("[data-slot='task-detail-scroll']")?.scrollTop).toBe(0);
  expect(screen.getByRole("button", { name: "1 new comment" })).toBeVisible();
});

test("a Task on a hidden native surface stays unread until the surface shows", async () => {
  const task = await openTaskTab();
  const setSurface = (visible: boolean) =>
    act(async () => {
      document.documentElement.dataset.sigoSurfaceVisible = String(visible);
      document.dispatchEvent(new CustomEvent("sigo-surface-visibility"));
    });
  onTestFinished(() => void delete document.documentElement.dataset.sigoSurfaceVisible);
  await setSurface(false);
  await task.say();
  await settle();
  expect(task.isUnread()).toBe(true);
  await setSurface(true);
  await waitFor(() => expect(task.isUnread()).toBe(false));
});
