import type { CreatePersonalAccessToken } from "@sigo/accounts/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { readAccountBearerToken } from "../account/account-api.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { desktopProxyFetch } from "../desktop/desktop-proxy-fetch.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { createAccessTokensApi, type AccessTokensApi } from "./access-tokens-api.ts";

// Personal access token data for Settings: Web sends its own Account Bearer, Desktop goes through the main-process
// proxy (ADR-0014). The list is cached per Service; the full token from `create` lives only in the show-once dialog's
// component state and never enters the query cache.

function accessTokensKey(origin: string) {
  return queryKeys.service(origin, "accounts", "personal-access-tokens");
}

/** Account sign-in state for the workbench Service: `pending` while it is still being read. */
function useAccountSignIn(): "signed_in" | "signed_out" | "pending" {
  const { host, service } = useWorkbench();
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(host ? undefined : service);
  if (!service) return "signed_out";
  if (host) {
    if (desktopAccount.isPending) return "pending";
    return desktopAccount.data?.kind === "signed_in" ? "signed_in" : "signed_out";
  }
  if (browserSession.isPending) return "pending";
  return browserSession.data ? "signed_in" : "signed_out";
}

/**
 * Whether Settings lists Personal access tokens: hidden when signed out (decision 0096). While the account is still
 * being read the section stays available, so a `?settings=tokens` deep link does not bounce to the default section.
 */
export function useAccessTokensAvailable(): boolean {
  return useAccountSignIn() !== "signed_out";
}

/** Token management API for the signed-in account, or undefined while signed out. */
export function useAccessTokensApi(): { origin: string; api: AccessTokensApi } | undefined {
  const { host, service } = useWorkbench();
  const bridge = useDesktopBridge();
  const signedIn = useAccountSignIn() === "signed_in";
  if (!service || !signedIn) return undefined;
  const origin = service.origin;
  if (host) {
    const cloud = bridge?.cloud;
    return (
      cloud && { origin, api: createAccessTokensApi({ origin, fetch: desktopProxyFetch(cloud) }) }
    );
  }
  const token = readAccountBearerToken(service);
  if (!token) return undefined;
  return {
    origin,
    api: createAccessTokensApi({
      origin,
      fetch: (request) => {
        const headers = new Headers(request.headers);
        headers.set("Authorization", `Bearer ${token}`);
        return fetch(new Request(request, { headers }));
      },
    }),
  };
}

export function useAccessTokenList(tokens: { origin: string; api: AccessTokensApi }) {
  return useQuery({
    queryKey: accessTokensKey(tokens.origin),
    queryFn: ({ signal }) => tokens.api.list(signal),
  });
}

/**
 * Create never retries: an unknown outcome may already have issued a token the person cannot see again. `gcTime: 0`
 * drops the finished mutation (which holds the full token) from the cache as soon as the dialog resets it.
 */
export function useCreateAccessToken(tokens: { origin: string; api: AccessTokensApi }) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: (input: CreatePersonalAccessToken) => tokens.api.create(input),
    onSettled: () => client.invalidateQueries({ queryKey: accessTokensKey(tokens.origin) }),
  });
}

export function useRevokeAccessToken(tokens: { origin: string; api: AccessTokensApi }) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (id: string) => tokens.api.revoke(id),
    onSettled: () => client.invalidateQueries({ queryKey: accessTokensKey(tokens.origin) }),
  });
}
