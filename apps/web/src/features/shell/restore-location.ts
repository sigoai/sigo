import type { AccountSession } from "@sigo/accounts/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { createWorkspacesApi, workspacesQueryKeys } from "@sigo/workspaces/headless";
import type { QueryClient } from "@tanstack/react-query";
import { redirect, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { readAccountBearerToken } from "../account/account-api.ts";
import { accountEnvironmentsQuery, accountSessionQuery } from "../account/account-session.ts";
import { botLink } from "../bots/bot-links.ts";
import { shownComputers } from "../computers/workbench-computers.ts";
import { computerLink, spaceLink, terminalRouteLink } from "../environment/computer-links.ts";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { explainerLink } from "../explainers/explainer-links.ts";
import { readCachedWorkspaces } from "../tasks/index.ts";
import { pageLink } from "../workspaces/workspaces-links.ts";
import { readLastLocation, type LastLocation } from "./last-location.ts";

// Returns a new page to where the person was (ADR-0098). The first page of each document may
// return to a remembered address. Later visits to the root resolve the next available place.

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The shell chose this address, so a target that is gone leads home instead of to an error. */
    restored?: boolean | undefined;
    workspaceId?: string | undefined;
    /** Even after the return is complete, automatic navigation may never enroll a device. */
    silent?: boolean | undefined;
  }
}

const shown = new WeakSet<QueryClient>();

/** The workbench has shown a page in this document. */
export function markWorkbenchShown(queryClient: QueryClient): void {
  shown.add(queryClient);
}

async function linkOf(location: LastLocation, queryClient: QueryClient, service: URL) {
  switch (location.kind) {
    case "computer":
      return location.core && location.space
        ? spaceLink(location.environmentId, location.core, location.space, location.layoutTab)
        : computerLink(location.environmentId);
    case "terminal":
      return terminalRouteLink(location);
    case "bot":
      return botLink(location.environmentId, location.botId);
    case "workspace": {
      const known =
        queryClient.getQueryData<Workspace[]>(workspacesQueryKeys.list(service.origin)) ??
        readCachedWorkspaces(service.origin);
      const token = readAccountBearerToken(service);
      if (!token && !known) return;
      const api = createWorkspacesApi({
        origin: service.origin,
        fetch: (request) => {
          const headers = new Headers(request.headers);
          headers.set("Authorization", `Bearer ${token}`);
          return fetch(new Request(request, { headers }));
        },
      });
      const list =
        known ??
        (await queryClient.ensureQueryData(
          api.utils.list.queryOptions({ queryKey: workspacesQueryKeys.list(api.origin) }),
        ));
      const address = list?.find(({ id }) => id === location.workspaceId)?.address;
      return address ? pageLink({ ...(location.page ?? { kind: "tasks" }), address }) : undefined;
    }
    case "explainer":
      return explainerLink(location.explainerId);
  }
}

/**
 * A computer is opened again only while this build offers it and this browser holds its device key.
 * The route uses the existing key silently and returns here if the computer needs approval.
 */
async function canReturn(
  queryClient: QueryClient,
  service: URL,
  location: LastLocation,
): Promise<boolean> {
  if (!("environmentId" in location)) return true;
  const { environmentId } = location;
  const [listed, keys] = await Promise.all([
    queryClient.ensureQueryData(accountEnvironmentsQuery(service)),
    deviceKeyEnvironments(service.origin),
  ]);
  return (
    shownComputers(listed.environments).some(({ id }) => id === environmentId) &&
    keys.includes(environmentId)
  );
}

/** Throws the redirect to the last location when the first page of this document is the root. */
export async function restoreLastLocation(queryClient: QueryClient, service: URL): Promise<void> {
  if (shown.has(queryClient)) return;
  const session = queryClient.getQueryData<AccountSession | null>(
    accountSessionQuery(service).queryKey,
  );
  if (!session) return;
  const location = readLastLocation({ origin: service.origin, accountId: session.user.id });
  if (!location) return;
  const allowed = await canReturn(queryClient, service, location).catch(() => {
    // The home page reports an unreadable account itself.
    return false;
  });
  const link = allowed ? await linkOf(location, queryClient, service) : undefined;
  if (link) throw redirect({ ...link, state: { restored: true }, replace: true });
}

/**
 * Leads home when a restored address turns out to name something that is `gone`. Once it was `there`
 * the return is complete: what disappears later is explained by its own page.
 */
export function useRestoredFallback(target: "there" | "gone" | undefined): void {
  const navigate = useNavigate();
  const { history } = useRouter();
  const restored = useLocation({ select: ({ state }) => state.restored === true });
  useEffect(() => {
    if (!restored) return;
    if (target === "gone")
      void navigate({ to: "/", search: ({ settings }) => ({ settings }), replace: true });
    if (target !== "there") return;
    const { href, state } = history.location;
    history.replace(href, { ...state, restored: undefined, silent: true });
  }, [target, restored, navigate, history]);
}
