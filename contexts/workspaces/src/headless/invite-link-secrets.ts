import { type ScopeCleanupParticipant } from "@sigo/state/react";
import { type QueryClient } from "@tanstack/react-query";

import type { WorkspaceInviteLink } from "../contract.ts";

// Session-only Invite link secrets: the freshly minted token and URL are kept per client until the
// Workspace list refreshes, because D1 stores only the token hash.

interface SessionInviteLinkSecret {
  readonly token: string;
  readonly url?: string;
}

export const secretsByClient: WeakMap<
  QueryClient,
  Map<string, SessionInviteLinkSecret>
> = new WeakMap();
const observedClients = new WeakSet<QueryClient>();

export function inviteLinkSecretKey(origin: string, workspaceId: string): string {
  return `${origin}\0${workspaceId}`;
}

function getSessionSecrets(queryClient: QueryClient): Map<string, SessionInviteLinkSecret> {
  let secrets = secretsByClient.get(queryClient);
  if (!secrets) {
    secrets = new Map();
    secretsByClient.set(queryClient, secrets);
  }
  if (!observedClients.has(queryClient)) {
    observedClients.add(queryClient);
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "removed") return;
      const key = event.query.queryKey;
      if (
        key[0] === "service" &&
        typeof key[1] === "string" &&
        key[2] === "workspaces" &&
        key[3] === "inviteLink" &&
        typeof key[4] === "string"
      ) {
        secretsByClient.get(queryClient)?.delete(inviteLinkSecretKey(key[1], key[4]));
      }
    });
  }
  return secrets;
}

/**
 * Clears cached in-memory Invite link secrets for `queryClient` (all origins, or only `origin` when provided).
 * Invoke on sign-out or account switch so raw tokens from a previous session never leak into the next.
 */
export function clearSessionInviteLinkSecrets(queryClient: QueryClient, origin?: string): void {
  const secrets = secretsByClient.get(queryClient);
  if (!secrets) return;
  if (origin === undefined) {
    secrets.clear();
    return;
  }
  const prefix = `${origin}\0`;
  for (const key of secrets.keys()) {
    if (key.startsWith(prefix)) secrets.delete(key);
  }
}

/** Access cleanup participant clearing in-memory raw Invite link secrets whenever a Service scope closes or rotates. */
export const workspacesCleanup: ScopeCleanupParticipant = {
  onKept: (client, scope) => {
    if (scope.kind === "service") clearSessionInviteLinkSecrets(client, scope.origin);
  },
};

/**
 * Synchronizes an Invite link response with the per-`QueryClient` in-memory secret cache: stores freshly minted or
 * rotated raw tokens, drops the secret when disabled, and merges a cached secret back onto metadata-only GET replies.
 */
export function syncInviteLinkSecret(
  queryClient: QueryClient,
  origin: string,
  workspaceId: string,
  link: WorkspaceInviteLink,
): WorkspaceInviteLink {
  const secrets = getSessionSecrets(queryClient);
  const key = inviteLinkSecretKey(origin, workspaceId);
  if (!link.enabled) {
    secrets.delete(key);
    return link;
  }
  if (link.token) {
    secrets.set(key, {
      token: link.token,
      ...(link.url !== undefined && { url: link.url }),
    });
    return link;
  }
  const cached = secrets.get(key);
  if (!cached) return link;
  return {
    ...link,
    token: cached.token,
    ...(cached.url !== undefined && { url: cached.url }),
  };
}

/** Builds the Workspace API client for one Service origin; `fetch` attaches credentials and performs the request. */
