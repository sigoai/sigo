import type { AccountEnvironments } from "@sigo/relay/contract";
import { queryKeys, type ScopeCleanupParticipant } from "@sigo/state/react";
import {
  skipToken,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryFunction,
  type UseMutationResult,
  type UseQueryOptions,
  type UseSuspenseQueryOptions,
} from "@tanstack/react-query";

import type { ServiceProbe } from "../client.ts";
import {
  desktopAccountSchema,
  desktopEnvironmentsSchema,
  type AccountProvider,
  type AccountSession,
  type DesktopAccountState,
  type DesktopEnvironments,
  type DeviceReview,
} from "../contract.ts";

type Read<T> = (signal: AbortSignal) => Promise<T>;
type ReadQueryOptions<T> = Omit<UseSuspenseQueryOptions<T>, "queryFn"> & {
  readonly queryFn: QueryFunction<T>;
};
type AccountKey = readonly ["service", string, "accounts"];

export const accountQueryKeys: {
  scope(origin: string): AccountKey;
  session(origin: string): readonly [...AccountKey, "session"];
  probe(origin: string): readonly [...AccountKey, "probe"];
  environments(origin: string): readonly [...AccountKey, "environments"];
  review(origin: string, code: string): readonly [...AccountKey, "device-review", string];
  hostEnvironments(origin: string): readonly [...AccountKey, "host-environments"];
  host(): readonly ["host", "accounts"];
} = {
  scope: (origin) => queryKeys.service(origin, "accounts"),
  session: (origin) => queryKeys.service(origin, "accounts", "session"),
  probe: (origin) => queryKeys.service(origin, "accounts", "probe"),
  environments: (origin) => queryKeys.service(origin, "accounts", "environments"),
  review: (origin, code) => queryKeys.service(origin, "accounts", "device-review", code),
  hostEnvironments: (origin) => queryKeys.service(origin, "accounts", "host-environments"),
  host: () => queryKeys.host("accounts"),
};

/**
 * A Service clear keeps the Account session query so mounted route guards stay bound, then
 * publishes signed out. Stale-only clears leave it for the Service reset to re-read.
 */
export const accountSessionCleanup: ScopeCleanupParticipant = {
  keep: (key, scope) =>
    key[0] === "service" &&
    key[1] === scope.origin &&
    key[2] === "accounts" &&
    key[3] === "session",
  onKept: (client, scope, staleOnly) => {
    if (scope.kind !== "service" || staleOnly) return;
    const sessionKey = accountQueryKeys.session(scope.origin);
    void client.cancelQueries({ queryKey: sessionKey, exact: true });
    client.setQueryData(sessionKey, null);
  },
};

const COMPUTERS_REFRESH_MS = 10_000;

/** Route guards and the shell share a session. Account changes explicitly refresh or clear it. */
export function accountSessionQueryOptions(
  serviceOrigin: string,
  read: Read<AccountSession>,
): ReadQueryOptions<AccountSession> {
  return {
    queryKey: accountQueryKeys.session(serviceOrigin),
    queryFn: ({ signal }) => read(signal),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  };
}

/** Keep the latest verified certificate within the same account directory and EnvironmentLink. */
function keepNewerChannelKeys<T extends AccountEnvironments["environments"][number]>(
  previous: AccountEnvironments | undefined,
  incoming: T[],
): T[] {
  if (!previous) return incoming;
  const byId = new Map(previous.environments.map((environment) => [environment.id, environment]));
  return incoming.map((environment) => {
    const before = byId.get(environment.id);
    const cached = before?.channelKeyCertificate;
    const next = environment.channelKeyCertificate;
    if (
      !cached ||
      before.generation !== environment.generation ||
      before.publicKey !== environment.publicKey ||
      cached.notAfter <= Date.now() ||
      (next && next.notAfter > cached.notAfter)
    ) {
      return environment;
    }
    return { ...environment, channelKeyCertificate: cached };
  });
}

export function accountEnvironmentsQueryOptions(
  serviceOrigin: string,
  read: Read<AccountEnvironments>,
): ReadQueryOptions<AccountEnvironments> {
  return {
    queryKey: accountQueryKeys.environments(serviceOrigin),
    async queryFn({ client, queryKey, signal }) {
      const directory = await read(signal);
      const previous = client.getQueryData<AccountEnvironments>(queryKey);
      return { ...directory, environments: keepNewerChannelKeys(previous, directory.environments) };
    },
    refetchInterval: COMPUTERS_REFRESH_MS,
    retry: false,
  };
}

export function deviceReviewQueryOptions(
  serviceOrigin: string,
  userCode: string,
  read: Read<DeviceReview | undefined>,
): ReadQueryOptions<DeviceReview | null> {
  return {
    queryKey: accountQueryKeys.review(serviceOrigin, userCode),
    queryFn: async ({ signal }) => (await read(signal)) ?? null,
    staleTime: Infinity,
    retry: false,
  };
}

export type MobileAccountState =
  | { kind: "unavailable"; problem: Extract<ServiceProbe, { ok: false }> }
  | { kind: "signed_out"; providers: AccountProvider[]; lark?: boolean }
  | { kind: "signed_in"; name: string; email: string };

export function accountProbeQueryOptions(
  serviceOrigin: string,
  probe: Read<ServiceProbe>,
  enabled: boolean,
): UseQueryOptions<Extract<MobileAccountState, { kind: "unavailable" | "signed_out" }>> {
  return {
    queryKey: accountQueryKeys.probe(serviceOrigin),
    async queryFn({ signal }) {
      const result = await probe(signal);
      return result.ok
        ? {
            kind: "signed_out",
            providers: result.metadata.providers,
            ...(result.metadata.lark && { lark: true }),
          }
        : { kind: "unavailable", problem: result };
    },
    enabled,
    retry: false,
  };
}

export function hostAccountQueryOptions(
  read?: () => Promise<unknown>,
): UseQueryOptions<DesktopAccountState> {
  return {
    queryKey: queryKeys.host("accounts", "session"),
    queryFn: async () =>
      read ? desktopAccountSchema.parse(await read()) : { kind: "unavailable" },
  };
}

export function hostAccountEnvironmentsQueryOptions(
  serviceOrigin: string,
  read: (() => Promise<unknown>) | undefined,
): UseQueryOptions<DesktopEnvironments | null> {
  return {
    queryKey: accountQueryKeys.hostEnvironments(serviceOrigin),
    queryFn: read
      ? async ({ client, queryKey }) => {
          const directory = desktopEnvironmentsSchema.parse(await read());
          if (!directory) return null;
          const previous = client.getQueryData<DesktopEnvironments | null>(queryKey);
          return {
            ...directory,
            environments: keepNewerChannelKeys(previous ?? undefined, directory.environments),
          };
        }
      : skipToken,
    refetchInterval: COMPUTERS_REFRESH_MS,
    retry: false,
  };
}

export async function clearServiceAccountQueries(
  client: QueryClient,
  origin: string,
): Promise<void> {
  const scope = { queryKey: queryKeys.service(origin) };
  await client.cancelQueries(scope);
  client.setQueryData(accountQueryKeys.session(origin), null);
  const sessionKey = accountQueryKeys.session(origin);
  client.removeQueries({
    ...scope,
    predicate: (query) => sessionKey.some((part, index) => query.queryKey[index] !== part),
  });
}

/** A one-use handoff replaced the bearer. Drop the former Account's cached data before reading again. */
export async function resetServiceAccountQueries(
  client: QueryClient,
  origin: string,
): Promise<void> {
  const scope = { queryKey: queryKeys.service(origin) };
  await client.cancelQueries(scope);
  client.removeQueries(scope);
}

export function useEndAccountSession<T = void>(
  origin: string,
  endSession: () => Promise<T>,
  after?: (result: T) => void | Promise<void>,
): UseMutationResult<T, Error, void> {
  const client = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.service(origin, "accounts", "end-session"),
    mutationFn: endSession,
    retry: false,
    networkMode: "always",
    async onSuccess(result) {
      await clearServiceAccountQueries(client, origin);
      await after?.(result);
    },
  });
}

export function useDeviceReviewDecision(
  origin: string,
  userCode: string,
  decide: (choice: "approve" | "deny") => Promise<void>,
): UseMutationResult<void, Error, "approve" | "deny"> {
  const client = useQueryClient();
  const reviewKey = accountQueryKeys.review(origin, userCode);
  return useMutation({
    mutationKey: reviewKey,
    mutationFn: decide,
    retry: false,
    networkMode: "always",
    async onSuccess() {
      await Promise.all([
        client.invalidateQueries({ queryKey: reviewKey, exact: true, refetchType: "none" }),
        client.invalidateQueries({ queryKey: accountQueryKeys.environments(origin), exact: true }),
      ]);
    },
  });
}

export function useRefreshAccountEnvironments(origin: string): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: accountQueryKeys.environments(origin), exact: true }),
      client.invalidateQueries({
        queryKey: accountQueryKeys.hostEnvironments(origin),
        exact: true,
      }),
    ]);
  };
}

export function useRefreshAccountSession(origin: string): () => void {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: accountQueryKeys.session(origin), exact: true });
    void client.invalidateQueries({ queryKey: accountQueryKeys.probe(origin), exact: true });
  };
}
