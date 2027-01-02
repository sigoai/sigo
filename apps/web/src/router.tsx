import { accountQueryKeys, clearServiceAccountQueries } from "@sigo/accounts/headless";
import { createSigoQueryClient } from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRouter,
  defaultParseSearch,
  defaultStringifySearch,
  type RouterHistory,
} from "@tanstack/react-router";

import type { AccountNotice } from "./features/account/account-session.ts";
import { clearRetiredDesktopHandoff } from "./features/account/page-location.ts";
import { readDesktopHost, type DesktopHost } from "./features/desktop-host/desktop-host.ts";
import {
  authorizeWebService,
  bindWebAccessQueries,
  clearWebService,
  restoreWebAccessFences,
} from "./features/security/access-scopes.ts";
import { RouteError, RouteNotFound, RoutePending } from "./route-states.tsx";
import { routeTree } from "./routeTree.gen.ts";

/**
 * Router context (ADR-0087): carries the shared page `QueryClient` and, when embedded inside an NSH Desktop
 * Web surface (`sigo-app://web/`), the `DesktopHost` (`host: "desktop"`) bridge controller.
 */
export interface RouterContext {
  desktopHost?: DesktopHost;
  queryClient: QueryClient;
}

const pageTextFields = [
  "view",
  "label",
  "status",
  "comment",
  "tab",
  "conversation",
  "outside",
  "decision",
  "task",
  "message",
  "find",
] as const;

/** Router factory shared by app entrypoint and tests; tests inject a mock context and memory history. */
export function createAppRouter(context: RouterContext, history?: RouterHistory) {
  return createRouter({
    routeTree,
    // Page identifiers are text even when they look like JSON (e.g. 1e5 or true).
    parseSearch: (search) => {
      const parsed: Record<string, unknown> = defaultParseSearch(search);
      const query = new URLSearchParams(search);
      for (const key of pageTextFields) {
        const values = query.getAll(key);
        if (values.length === 1) parsed[key] = values[0];
      }
      return parsed;
    },
    stringifySearch: (search) => {
      const encoded = defaultStringifySearch(search);
      const query = new URLSearchParams(encoded);
      for (const key of pageTextFields) {
        const value = search[key];
        if (typeof value === "string") query.set(key, value);
      }
      return encoded ? "?" + query.toString() : "";
    },
    context,
    defaultPendingComponent: RoutePending,
    // Replace loading state as soon as data arrives instead of holding the page for the default 500ms minimum.
    defaultPendingMinMs: 0,
    defaultErrorComponent: RouteError,
    // Show full-page Not Found for unknown URLs instead of rendering partially inside a parent route.
    notFoundMode: "root",
    defaultNotFoundComponent: RouteNotFound,
    ...(history && { history }),
  });
}

/**
 * Detects whether this page is hosted inside an NSH Desktop Web surface (`host: "desktop"`).
 * During build-time SPA shell prerendering in Node without `window`, `desktopHost` is absent.
 */
export function detectRouterContext(queryClient: QueryClient): RouterContext {
  const desktopHost = readDesktopHost();
  return { ...(desktopHost && { desktopHost }), queryClient };
}

/** TanStack Start router entrypoint: creates `QueryClient` on startup, detects host mode, and invokes the router factory. */
export function getRouter() {
  const queryClient = createSigoQueryClient();
  const context = detectRouterContext(queryClient);
  const desktopHost = context.desktopHost;
  if (typeof window !== "undefined") {
    clearRetiredDesktopHandoff();
    bindWebAccessQueries(queryClient);
    restoreWebAccessFences();
  }
  if (desktopHost) {
    let lastStatus = desktopHost.getSnapshot().status;
    let lastAccountId = desktopHost.getSnapshot().accountId;
    let lastOrigin = desktopHost.serviceOrigin?.origin;
    if (lastOrigin) void authorizeWebService(lastOrigin);
    desktopHost.subscribe(() => {
      const next = desktopHost.getSnapshot();
      const origin = next.serviceOrigin ?? lastOrigin ?? desktopHost.serviceOrigin?.origin;
      const becameAuthenticated =
        next.status === "authenticated" &&
        (lastStatus !== "authenticated" ||
          (lastAccountId !== undefined && next.accountId !== lastAccountId));
      const becameSignedOut = lastStatus === "authenticated" && next.status === "signed_out";
      const previousOrigin = lastOrigin;
      lastStatus = next.status;
      lastAccountId = next.accountId;
      if (origin) lastOrigin = origin;
      if (becameAuthenticated && origin) {
        void authorizeWebService(origin).then(() =>
          queryClient.invalidateQueries({ queryKey: accountQueryKeys.scope(origin) }),
        );
      } else if (becameSignedOut && (origin ?? previousOrigin)) {
        const clearedOrigin = origin ?? previousOrigin!;
        void clearWebService(clearedOrigin).then(() =>
          clearServiceAccountQueries(queryClient, clearedOrigin),
        );
      }
    });
  }
  return createAppRouter(context);
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
  interface HistoryState {
    tabId?: string;
    /** One-time notice carried to `/login`; still validated as external input on read (`readAccountNotice`). */
    accountNotice?: AccountNotice;
    /** This visit to a Workspace's sign-in link already opened Lark, so coming back waits for a press. */
    wentToLark?: boolean;
  }
}
