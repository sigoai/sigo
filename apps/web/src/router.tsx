import { desktopAccountSchema } from "@sigo/accounts/contract";
import {
  accountQueryKeys,
  clearServiceAccountQueries,
  hostAccountQueryOptions,
} from "@sigo/accounts/headless";
import { isRelayId } from "@sigo/relay/contract";
import { createSigoQueryClient } from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";

import type { AccountNotice } from "./features/account/account-session.ts";
import type { DesktopConnectedNavigationState } from "./features/account/desktop-connected-handoff.ts";
import { readDesktopHost, type DesktopHost } from "./features/desktop-host/desktop-host.ts";
import { readDesktopBridge, type DesktopWorkbench } from "./features/desktop/desktop-workbench.ts";
import { readDesktopService } from "./features/desktop/host-relay-account.ts";
import { readLocalEnvironmentMark } from "./features/environment/local-session.ts";
import {
  authorizeWebService,
  bindWebAccessQueries,
  clearWebService,
  restoreWebAccessFences,
} from "./features/security/access-scopes.ts";
import { RouteError, RouteNotFound, RoutePending } from "./route-states.tsx";
import { routeTree } from "./routeTree.gen.ts";

/**
 * Router context (ADR-0014): two orthogonal dimensions plus the shared page `QueryClient`.
 * - `local`: local Environment connection. Present when connected directly to this Computer's Host daemon (Desktop window via main process, local browser via same-origin `/api`),
 *   carrying the local Environment id (from the page's local Environment mark, validated; undefined if the Desktop shell lacks a valid mark, causing guards to show an error state). Absent on hosted Web.
 * - `host`: native shell (Host). Present only on Desktop; the bridge provided by preload containing only native shell capabilities.
 */
export interface RouterContext {
  local?: LocalEnvironment;
  host?: DesktopWorkbench;
  desktopHost?: DesktopHost;
  queryClient: QueryClient;
}

/** Local Environment connection. */
export interface LocalEnvironment {
  readonly environmentId: string | undefined;
}

/** Router factory shared by app entrypoint and tests; tests inject a mock context and memory history. */
export function createAppRouter(context: RouterContext, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context,
    defaultPendingComponent: RoutePending,
    // Replace loading state as soon as data arrives instead of holding the page for the default 500ms minimum.
    defaultPendingMinMs: 0,
    defaultErrorComponent: RouteError,
    // Show full-page Not Found for unknown URLs instead of rendering partially inside a parent route like the workbench.
    notFoundMode: "root",
    defaultNotFoundComponent: RouteNotFound,
    ...(history && { history }),
  });
}

/**
 * Detect the two dimensions from the current environment, each from its own source: local Environment connection checks only the page's local Environment mark
 * (present on both Host daemon-served local pages and Desktop workbench protocol pages); Host checks only the preload bridge.
 * If the Desktop shell lacks a valid mark, the local Environment id is undefined and guards transition to an error state. During build-time SPA shell prerendering in Node without `window`, neither is present.
 */
export function detectRouterContext(queryClient: QueryClient): RouterContext {
  const host = readDesktopBridge();
  const desktopHost = host ? undefined : readDesktopHost();
  const marked = readLocalEnvironmentMark();
  const local =
    marked !== undefined || host
      ? { local: { environmentId: isRelayId(marked) ? marked : undefined } }
      : {};
  return { ...(host && { host }), ...(desktopHost && { desktopHost }), ...local, queryClient };
}

/** TanStack Start router entrypoint: creates `QueryClient` on startup, detects both dimensions, and invokes the router factory. */
export function getRouter() {
  const queryClient = createSigoQueryClient();
  const context = detectRouterContext(queryClient);
  const desktop = context.host;
  const desktopHost = context.desktopHost;
  if (typeof window !== "undefined") {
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
  if (desktop) {
    let revision = 0;
    const hostAccountKey = hostAccountQueryOptions().queryKey;
    desktop.onAccountChange((endedOrigin) => {
      const version = ++revision;
      const erased = endedOrigin ? clearWebService(endedOrigin) : Promise.resolve();
      if (endedOrigin) {
        void queryClient.cancelQueries({ queryKey: hostAccountKey, exact: true });
        queryClient.setQueryData(hostAccountKey, { kind: "unavailable" });
      }
      void desktop
        .account()
        .then(async (raw) => {
          if (version !== revision) return;
          const account = desktopAccountSchema.parse(raw);
          const service = readDesktopService(desktop);
          if (account.kind === "signed_in" && service) {
            await erased;
            if (version !== revision) return;
            await authorizeWebService(service.origin);
          }
          if (version !== revision) return;
          queryClient.setQueryData(hostAccountKey, account);
          if (service)
            void queryClient.invalidateQueries({
              queryKey: accountQueryKeys.scope(service.origin),
            });
        })
        .catch(() => undefined);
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
    /** One-time Desktop authorization code carried to `/desktop/connected` by `/login` `Continue as`; validated and cleared on read. */
    desktopConnected?: DesktopConnectedNavigationState;
  }
}
