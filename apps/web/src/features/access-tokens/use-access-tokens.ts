import type { CreatePersonalAccessToken } from "@sigo/accounts/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  useAccountSignIn,
  useAccountTransport,
  type AccountSignIn,
} from "../account/account-transport.ts";
import {
  DesktopBridgeActionError,
  SensitiveActionErrorCode,
  type DesktopHost,
} from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import {
  AccessTokenCreationCancelled,
  AccessTokenLimitReached,
  AccessTokenRequestFailed,
  createAccessTokensApi,
  type AccessTokensApi,
} from "./access-tokens-api.ts";

// Personal access token data for Settings over the shared Account transport (Web Bearer, or the Desktop main-process
// proxy). The list is cached per Service; the full token from `create` lives only in the show-once dialog's component
// state and never enters the query cache.

/** Token management for the signed-in Account: its Service origin (the cache key) and the API bound to it. */
export interface AccessTokensClient {
  readonly origin: string;
  readonly api: AccessTokensApi;
}

function accessTokensKey(origin: string) {
  return queryKeys.service(origin, "accounts", "personal-access-tokens");
}

/**
 * Whether a session can manage Personal access tokens: not while signed out (decision 0100), and not for a Desktop
 * agent-mode session, which is itself a token and gets 403 from the management endpoints. While the account is still
 * being read the section stays available, so a `?settings=tokens` deep link does not bounce to the default section.
 */
export function accessTokensAvailable(signIn: AccountSignIn): boolean {
  if (signIn.kind === "signed_out") return false;
  return signIn.kind === "pending" || signIn.credential !== "personal_access_token";
}

/** Whether Settings lists Personal access tokens. */
export function useAccessTokensAvailable(): boolean {
  return accessTokensAvailable(useAccountSignIn());
}

function createDesktopHostAccessTokensApi(
  transport: NonNullable<ReturnType<typeof useAccountTransport>>,
  desktopHost: DesktopHost,
): AccessTokensApi {
  const base = createAccessTokensApi(transport);
  return {
    list: (signal) => base.list(signal),
    revoke: (id) => base.revoke(id),
    async create(input) {
      try {
        return await desktopHost.createPersonalAccessToken(input, transport.origin);
      } catch (error) {
        if (error instanceof DesktopBridgeActionError) {
          if (error.code === SensitiveActionErrorCode.LIMIT_REACHED) {
            throw new AccessTokenLimitReached();
          }
          if (error.code === SensitiveActionErrorCode.CANCELLED) {
            throw new AccessTokenCreationCancelled();
          }
          throw new AccessTokenRequestFailed(error.httpStatus);
        }
        throw error;
      }
    },
  };
}

/** Token management API for the signed-in account, or undefined while signed out or in Desktop agent mode. */
export function useAccessTokensApi(): AccessTokensClient | undefined {
  const transport = useAccountTransport();
  const desktopHost = useDesktopHost();
  const available = useAccessTokensAvailable();
  if (!transport || !available) return undefined;
  const api = desktopHost
    ? createDesktopHostAccessTokensApi(transport, desktopHost)
    : createAccessTokensApi(transport);
  return { origin: transport.origin, api };
}

export function useAccessTokenList(tokens: AccessTokensClient) {
  return useQuery({
    queryKey: accessTokensKey(tokens.origin),
    queryFn: ({ signal }) => tokens.api.list(signal),
  });
}

/**
 * Create never retries: an unknown outcome may already have issued a token the person cannot see again. `gcTime: 0`
 * drops the finished mutation (which holds the full token) from the cache as soon as the dialog resets it.
 */
export function useCreateAccessToken(tokens: AccessTokensClient) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: (input: CreatePersonalAccessToken) => tokens.api.create(input),
    onSettled: () => client.invalidateQueries({ queryKey: accessTokensKey(tokens.origin) }),
  });
}

export function useRevokeAccessToken(tokens: AccessTokensClient) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (id: string) => tokens.api.revoke(id),
    onSettled: () => client.invalidateQueries({ queryKey: accessTokensKey(tokens.origin) }),
  });
}
