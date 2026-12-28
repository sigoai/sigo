import type { AccountSession } from "@sigo/accounts/contract";
import type { QueryClient } from "@tanstack/react-query";
import { redirect, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { accountEnvironmentsQuery, accountSessionQuery } from "../account/account-session.ts";
import { botLink } from "../bots/bot-links.ts";
import { shownComputers } from "../computers/workbench-computers.ts";
import { computerLink, terminalRouteLink } from "../environment/computer-links.ts";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { readLastLocation, type LastLocation } from "./last-location.ts";

// Returns a new page to where the person was (ADR-0098). Only the first page of a document is
// moved: whoever goes home from inside the workbench wants to be there. Home is Bots (decision 0227).

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The shell chose this address, so a target that is gone leads home instead of to an error. */
    restored?: boolean | undefined;
    /**
     * Nobody asked for the computer of this address, so it is not asked for approval. This is where to go when it
     * does not trust this browser (see `computer-in-front.ts`).
     */
    unasked?: "/" | "/computers" | undefined;
  }
}

/** An address that the shell chose, not the person. */
export const RESTORED = { restored: true, unasked: "/" } as const;

const shown = new WeakSet<QueryClient>();

/** The workbench has shown a page in this document. */
export function markWorkbenchShown(queryClient: QueryClient): void {
  shown.add(queryClient);
}

/** The address of a remembered page. */
export function linkOf(location: LastLocation) {
  switch (location.kind) {
    case "computers":
      return { to: "/computers", search: {} } as const;
    case "computer":
      return computerLink(location.environmentId, location);
    case "terminal":
      return terminalRouteLink(location);
    case "bot":
      return botLink(location.environmentId, location.botId);
    case "workspace":
      return { to: "/", search: { workspaces: location.workspaceId } } as const;
    case "explainer":
      return { to: "/", search: { explainers: location.explainerId } } as const;
  }
}

/**
 * A computer is opened again only while this build offers it and this browser holds its device key. The key is no
 * proof that the computer still trusts this browser, so the page asks it for nothing (`useComputerInFront`).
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

/** Throws the redirect to the last location when the first page of this document is the home page. */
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
  if (allowed) throw redirect({ ...linkOf(location), state: RESTORED, replace: true });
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
    if (target === "gone") void navigate({ to: "/", search: {}, replace: true });
    if (target !== "there") return;
    const { href, state } = history.location;
    history.replace(href, { ...state, restored: undefined });
  }, [target, restored, navigate, history]);
}
