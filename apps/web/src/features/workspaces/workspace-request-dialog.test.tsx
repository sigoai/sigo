import {
  AccountTokenStatus,
  decodeWebToNative,
  type DesktopBridgeTransport,
  encodeNativeToWeb,
  type NativeToWebInit,
  type ReportWorkspaceInbox,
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
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { createDesktopHost } from "../desktop-host/desktop-host.ts";
import { DesktopHostSurface } from "../desktop-host/desktop-web-tab-pool.tsx";
import { DesktopHostContext } from "../desktop-host/use-desktop-host.ts";

const SERVICE = new URL("https://api.sigo.test");
const INVITATION = {
  kind: "invitation",
  id: "i1",
  workspace: { id: "w1", name: "Payments", color: "tile-1" },
  inviterName: "Mei",
  role: "member",
  canJoin: true,
  createdAt: 5,
  expiresAt: 9,
};
const MENTION = {
  workspace: { id: "w2", name: "Growth", color: "tile-2" },
  taskKey: "GRO-1",
  taskTitle: "Refunds",
  commentId: "c1",
  actorName: "Mei",
  via: null,
  excerpt: "Is this right?",
  at: 7,
  since: 7,
};
const PAYMENTS = {
  id: "w1",
  name: "Payments",
  key: "PAY",
  color: "tile-1",
  version: 1,
  role: "member",
  memberCount: 2,
  membersCanInvite: false,
  canInvite: false,
  createdAt: 1,
  updatedAt: 1,
};

afterEach(() => vi.unstubAllGlobals());

/** The page in Desktop, signed in, over a Service with `inbox`. */
function renderDesktop(inbox: { items: unknown[]; mentions: unknown[] }) {
  const reports: ReportWorkspaceInbox[] = [];
  const routes: string[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const deliver = (message: NativeToWebInit) => {
    for (const listener of listeners) listener(encodeNativeToWeb(message));
  };
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: SERVICE.origin,
    send(bytes) {
      const { requestId, payload } = decodeWebToNative(bytes);
      if (payload.case === "reportWebRoute") routes.push(payload.value.route);
      if (payload.case === "reportWorkspaceInbox") reports.push(payload.value);
      if (payload.case !== "requestAccountToken") return;
      queueMicrotask(() => signIn(requestId));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const signIn = (requestId = "") =>
    deliver({
      requestId,
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: SERVICE.origin,
          token: "jwt",
          expiresAtMs: BigInt(Date.now() + 900_000),
          accountId: "acct-1",
        },
      },
    });
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input, init).url);
    asked.push(pathname);
    if (pathname === "/v1/workspaces/inbox") {
      // Joining waits for this answer, and the invitation is gone from the page by then.
      if (asked.length > 1) await new Promise((resolve) => setTimeout(resolve, 50));
      return Response.json({ items: inbox.items, notifications: [], mentions: inbox.mentions });
    }
    if (pathname === "/v1/workspaces/invitations/accept") {
      inbox.items = [];
      return Response.json({ workspace: PAYMENTS, alreadyMember: false });
    }
    throw new TypeError("Failed to fetch");
  });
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
              <DesktopHostSurface
                desktopHost={desktopHost}
                service={SERVICE}
                account={{ name: "Ada" }}
              />
            </DesktopHostContext>
          </QueryClientProvider>
        ),
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);
  act(() => signIn());
  return {
    reports,
    /** Routes that native heard of, oldest first. */
    routes,
    asked,
    open: (tabId: string, route: string) =>
      act(async () =>
        deliver({
          requestId: String(Date.now()),
          payload: {
            case: "navigateWebSurface",
            value: { tabId, route, activate: true, peek: false },
          },
        }),
      ),
    routeOf: (tabId: string) =>
      desktopHost.getTabPool().tabs.find((tab) => tab.tabId === tabId)?.route,
  };
}

test("native hears all that waits in Workspaces, once it was read", async () => {
  const page = renderDesktop({ items: [INVITATION], mentions: [MENTION] });
  await waitFor(() => expect(page.reports).toHaveLength(1));
  expect(page.reports[0]).toMatchObject({
    requests: [{ id: "i1", workspaceId: "w1", workspaceName: "Payments", sinceMs: 5n }],
    mentions: [
      {
        workspaceId: "w2",
        workspaceName: "Growth",
        taskKey: "GRO-1",
        taskTitle: "Refunds",
        commentId: "c1",
        sinceMs: 7n,
      },
    ],
  });
});

test("an invitation opens over the window, and joining opens its Workspace in the same tab", async () => {
  const page = renderDesktop({ items: [INVITATION], mentions: [] });
  await page.open("request:i1", "/?request=i1");
  await screen.findByRole("dialog", { name: "Needs you" });
  fireEvent.click(await screen.findByRole("button", { name: /^Join/ }));
  await waitFor(() => expect(page.asked).toContain("/v1/workspaces/invitations/accept"));
  await waitFor(() => expect(page.routeOf("request:i1")).toBe("/?workspaces=w1"));
  // At `/` native would close the tab, and the Workspace would open in another one.
  expect(page.routes).toEqual(["/?request=i1", "/?workspaces=w1"]);
});

test("a request that was answered on another device closes by itself", async () => {
  const page = renderDesktop({ items: [], mentions: [] });
  await page.open("request:i1", "/?request=i1");
  await waitFor(() => expect(page.routeOf("request:i1")).toBe("/"));
  expect(screen.queryByRole("dialog", { name: "Needs you" })).toBeNull();
});
