import { AccountRequestError } from "@sigo/accounts/client";
import { EXPLAINER_AVAILABILITY_PATH } from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { z } from "zod";

import { accountApi } from "../account/account-api.ts";
import { readBearer } from "../account/account-client.ts";
import { useNow } from "../inbox/inbox-screen.tsx";
import { clearMobileService, mobileAccess } from "../security/access-scopes.ts";
import {
  deleteMobileOfflineSnapshot,
  readMobileOfflineSnapshot,
  writeMobileOfflineSnapshot,
} from "../storage/offline-snapshot-db.ts";
import { explainerAccountScope } from "./explainer-request.ts";
const locatorTopic = "explainer-reader-account";
const locatorSchema = z.object({
  accountId: z.string().min(1),
  expiresAt: z.number().int().positive(),
  bearerHash: z.string().regex(/^[a-f0-9]{64}$/u),
});
type Locator = z.infer<typeof locatorSchema>;
type ReaderAccount =
  | (Locator & { offline: false })
  | (Omit<Locator, "bearerHash"> & { offline: true });

export function isExplainerTransportFailure(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
}

async function readLocator(scope: Parameters<typeof readMobileOfflineSnapshot>[0]) {
  try {
    const raw = await readMobileOfflineSnapshot(scope, locatorTopic);
    return raw ? locatorSchema.parse(JSON.parse(raw)) : undefined;
  } catch {
    // A missing or unreadable locator cannot authorize offline reading.
    return undefined;
  }
}

async function readLiveAccount(service: URL, bearer: string, signal: AbortSignal) {
  const session = await accountApi(service, async () => bearer).readSession(signal);
  if (!session || session.session.expiresAt.getTime() <= Date.now()) return;
  const response = await fetch(new URL(EXPLAINER_AVAILABILITY_PATH, service).href, {
    headers: { Authorization: `Bearer ${bearer}` },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (response.status === 401 && bearer === (await readBearer(service)))
    void clearMobileService(service.origin).catch(() => undefined);
  if ([401, 403, 404, 410].includes(response.status)) return;
  if (!response.ok) throw new Error("Explainers are unavailable");
  return { accountId: session.user.id, expiresAt: session.session.expiresAt.getTime() };
}

async function readReaderAccount(
  service: URL,
  signal: AbortSignal,
): Promise<ReaderAccount | undefined> {
  const scope = {
    origin: service.origin,
    accountId: "",
    environmentId: explainerAccountScope,
  };
  const lease = mobileAccess.lease(scope);
  const combined = AbortSignal.any([signal, lease.signal]);
  return mobileAccess.run<ReaderAccount | undefined>(lease, async () => {
    const bearer = await readBearer(service);
    combined.throwIfAborted();
    if (!bearer) {
      await deleteMobileOfflineSnapshot(scope, locatorTopic);
      return;
    }

    let identity: Omit<Locator, "bearerHash"> | undefined;
    try {
      identity = await readLiveAccount(service, bearer, combined);
    } catch (error) {
      combined.throwIfAborted();
      if (error instanceof AccountRequestError && [403, 404, 410].includes(error.status)) {
        await deleteMobileOfflineSnapshot(scope, locatorTopic);
        return;
      }
      if (!isExplainerTransportFailure(error)) throw error;
      const locator = await readLocator(scope);
      const bearerHash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, bearer);
      if (bearer !== (await readBearer(service))) return;
      combined.throwIfAborted();
      if (locator?.bearerHash === bearerHash && locator.expiresAt > Date.now())
        return { accountId: locator.accountId, expiresAt: locator.expiresAt, offline: true };
      return;
    }

    if (bearer !== (await readBearer(service))) return;
    combined.throwIfAborted();
    if (!identity) {
      await deleteMobileOfflineSnapshot(scope, locatorTopic);
      return;
    }
    const bearerHash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, bearer);
    combined.throwIfAborted();
    await writeMobileOfflineSnapshot(
      scope,
      locatorTopic,
      JSON.stringify({ ...identity, bearerHash }),
    ).catch(() => undefined);
    combined.throwIfAborted();
    return { ...identity, bearerHash, offline: false };
  });
}

export function useExplainerReaderAccount(service: URL) {
  const query = useQuery({
    queryKey: queryKeys.service(service.origin, "explainer-reader-account"),
    queryFn: async ({ signal }) => (await readReaderAccount(service, signal)) ?? null,
    networkMode: "always",
    gcTime: 0,
    retry: false,
  });
  const now = useNow();
  const account =
    !query.isError && query.data && query.data.expiresAt > now ? query.data : undefined;
  return {
    accountId: account?.accountId,
    bearerHash: account?.offline === false ? account.bearerHash : undefined,
    offline: account?.offline === true,
    loading: query.isLoading,
    /** The account is being checked, including again after a failure. */
    checking: query.isFetching,
    retry: query.refetch,
  };
}
