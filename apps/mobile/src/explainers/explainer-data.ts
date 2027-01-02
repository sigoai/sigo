import { accountSessionQueryOptions } from "@sigo/accounts/headless";
import {
  EXPLAINER_AVAILABILITY_PATH,
  EXPLAINER_SEARCH_PATH,
  EXPLAINERS_PATH,
  explainerListSchema,
  explainerSearchResultSchema,
  explainerSummarySchema,
  explainerThumbnailSchema,
  explainerVersionSchema,
  sharedExplainerListSchema,
  sharedExplainerVersionSchema,
  sharedExplainersPath,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { resolvedAddressSchema, WORKSPACES_PATH } from "@sigo/workspaces/contract";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { accountApi } from "../account/account-api.ts";
import { readBearer } from "../account/account-client.ts";
import { useNow } from "../inbox/use-now.ts";
import type { MobileExplainerPlace, MobileExplainerTarget } from "../mobile-launch.ts";
import { clearMobileService, mobileAccess } from "../security/access-scopes.ts";
import {
  deleteMobileOfflineSnapshot,
  readMobileOfflineSnapshot,
  writeMobileOfflineSnapshot,
} from "../storage/offline-snapshot-db.ts";
import { isExplainerTransportFailure } from "./explainer-reader-account.ts";
import { explainerAccountScope } from "./explainer-request.ts";
const cachedBody = z.discriminatedUnion("audience", [
  z.object({ audience: z.literal("owner"), version: explainerVersionSchema }),
  z.object({ audience: z.literal("workspace"), version: sharedExplainerVersionSchema }),
]);
type Body = z.infer<typeof cachedBody>;

async function request(service: URL, path: string, signal: AbortSignal, method = "GET") {
  signal.throwIfAborted();
  const bearer = await readBearer(service);
  signal.throwIfAborted();
  if (!bearer) return new Response(null, { status: 401 });
  const response = await fetch(new URL(path, service).href, {
    method,
    headers: { Authorization: `Bearer ${bearer}` },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (response.status === 401 && bearer === (await readBearer(service)))
    void clearMobileService(service.origin).catch(() => undefined);
  return response;
}

export function useExplainerAccount(service: URL | undefined) {
  const origin = service?.origin ?? "";
  const session = useQuery({
    ...accountSessionQueryOptions(origin, (signal) => {
      if (!service) throw new Error("Account Service unavailable");
      return accountApi(service).readSession(signal);
    }),
    enabled: service !== undefined,
  });
  const now = useNow();
  const sessionData = session.data;
  const accountId =
    sessionData && sessionData.session.expiresAt.getTime() > now ? sessionData.user.id : undefined;
  const available = useQuery({
    queryKey: queryKeys.service(origin, "explainer-availability", accountId),
    queryFn: async ({ signal }) =>
      !!service && (await request(service, EXPLAINER_AVAILABILITY_PATH, signal)).ok,
    enabled: !!accountId,
  });
  return { accountId, enabled: available.data === true };
}

export function useExplainerList(service: URL, accountId: string | undefined, shared: boolean) {
  return useQuery({
    queryKey: queryKeys.service(service.origin, "explainer-list", accountId, shared),
    queryFn: async ({ signal }) => {
      const response = await request(
        service,
        shared ? sharedExplainersPath() : EXPLAINERS_PATH,
        signal,
      );
      if (!response.ok) throw new Error("Could not load Explainers");
      return (shared ? sharedExplainerListSchema : explainerListSchema).parse(await response.json())
        .items;
    },
    enabled: !!accountId,
  });
}

export function useExplainerSearch(
  service: URL | undefined,
  accountId: string | undefined,
  input: string,
  enabled: boolean,
) {
  const query = input.trim().slice(0, 240);
  return useQuery({
    queryKey: queryKeys.service(service?.origin ?? "", "explainer-search", accountId, query),
    queryFn: async ({ signal }) => {
      if (!service) return [];
      const response = await request(
        service,
        `${EXPLAINER_SEARCH_PATH}?q=${encodeURIComponent(query)}`,
        signal,
      );
      if (!response.ok) throw new Error("Could not search Explainers");
      return explainerSearchResultSchema.parse(await response.json()).hits;
    },
    enabled: !!(accountId && query && enabled),
  });
}

export function useExplainerThumbnail(
  service: URL,
  accountId: string | undefined,
  target: MobileExplainerTarget,
  version: number,
  thumbnail: number | undefined,
) {
  const path = target.workspaceId
    ? sharedExplainersPath(target.workspaceId, target.id)
    : `${EXPLAINERS_PATH}/${target.id}`;
  return useQuery({
    queryKey: queryKeys.service(service.origin, "explainer-thumbnail", accountId, path, version),
    queryFn: async ({ signal }) => {
      const route = target.workspaceId
        ? `${path}?thumbnail=phone&version=${version}`
        : `${path}/versions/${version}/thumbnail?width=phone`;
      const response = await request(service, route, signal);
      if (!response.ok) return null;
      return `data:image/png;base64,${explainerThumbnailSchema.parse(await response.json()).png}`;
    },
    enabled: !!accountId && !!thumbnail,
  });
}

function bodyAccessLost(response: Response): boolean {
  if (response.ok) return false;
  if ([401, 403, 404, 410].includes(response.status)) return true;
  throw new Error("Could not load Explainer");
}

async function readLiveBody(
  service: URL,
  target: MobileExplainerTarget,
  signal: AbortSignal,
): Promise<Body | undefined> {
  if (target.workspaceId) {
    const response = await request(
      service,
      sharedExplainersPath(target.workspaceId, target.id),
      signal,
    );
    if (bodyAccessLost(response)) return;
    const version = sharedExplainerVersionSchema.parse(await response.json());
    if (version.entryId !== target.id || version.workspaceId !== target.workspaceId) return;
    return { audience: "workspace", version };
  }
  const path = `${EXPLAINERS_PATH}/${target.id}`;
  const opened = await request(service, `${path}/open`, signal, "POST");
  if (bodyAccessLost(opened)) return;
  const summary = explainerSummarySchema.parse(await opened.json());
  if (summary.id !== target.id || summary.deletedAt != null) return;
  const response = await request(service, `${path}/versions/${summary.version}`, signal);
  if (bodyAccessLost(response)) return;
  const version = explainerVersionSchema.parse(await response.json());
  if (version.id !== target.id || version.version !== summary.version) return;
  return { audience: "owner", version };
}

type OfflineScope = Parameters<typeof readMobileOfflineSnapshot>[0];

/** The Workspace at an address, or nothing when the person is in none there. */
async function readLiveWorkspace(service: URL, address: string, signal: AbortSignal) {
  const response = await request(
    service,
    `${WORKSPACES_PATH}/resolve-address?${new URLSearchParams({ address })}`,
    signal,
  );
  if (bodyAccessLost(response)) return;
  const found = resolvedAddressSchema.parse(await response.json());
  return found.kind === "member" ? found.workspace.id : undefined;
}

function bodyTopic({ workspaceId, id }: MobileExplainerTarget) {
  return `explainer:${JSON.stringify([workspaceId, id])}`;
}

/**
 * Names the Workspace of a link. What an address led to is kept beside the saved Explainers, so a
 * known link also opens offline.
 */
async function resolveTarget(
  service: URL,
  target: MobileExplainerPlace,
  scope: OfflineScope,
  signal: AbortSignal,
  offlineOnly: boolean,
): Promise<MobileExplainerTarget | undefined> {
  if (!("address" in target)) return target;
  const address = target.address.toLowerCase();
  const topic = `workspace-address:${address}`;
  const within = (workspaceId: string | undefined) =>
    workspaceId ? { id: target.id, workspaceId } : undefined;
  const readSaved = async () =>
    within(await readMobileOfflineSnapshot(scope, topic).catch(() => undefined));
  if (offlineOnly) return readSaved();
  let workspaceId: string | undefined;
  try {
    workspaceId = await readLiveWorkspace(service, address, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!isExplainerTransportFailure(error)) throw error;
    return readSaved();
  }
  signal.throwIfAborted();
  if (workspaceId)
    await writeMobileOfflineSnapshot(scope, topic, workspaceId).catch(() => undefined);
  else {
    const saved = await readSaved();
    if (saved) await deleteMobileOfflineSnapshot(scope, bodyTopic(saved));
    await deleteMobileOfflineSnapshot(scope, topic);
  }
  return within(workspaceId);
}

async function readOfflineBody(scope: OfflineScope, topic: string, signal: AbortSignal) {
  const encoded = await readMobileOfflineSnapshot(scope, topic).catch(() => undefined);
  const parsed = cachedBody.safeParse(encoded ? JSON.parse(encoded) : undefined);
  signal.throwIfAborted();
  return { body: parsed.success ? parsed.data : undefined, offline: true };
}

export function useExplainerBody(
  service: URL,
  accountId: string | undefined,
  target: MobileExplainerPlace,
  offlineOnly = false,
) {
  return useQuery({
    queryKey: queryKeys.service(
      service.origin,
      "explainer-body",
      accountId,
      "address" in target ? target.address : target.workspaceId,
      target.id,
      offlineOnly,
    ),
    queryFn: async ({ signal }): Promise<{ body?: Body | undefined; offline: boolean }> => {
      if (!accountId) return { offline: false };
      const scope = { origin: service.origin, accountId, environmentId: explainerAccountScope };
      const lease = mobileAccess.lease(scope);
      const combined = AbortSignal.any([signal, lease.signal]);
      return (
        (await mobileAccess.run(lease, async () => {
          combined.throwIfAborted();
          const named = await resolveTarget(service, target, scope, combined, offlineOnly);
          combined.throwIfAborted();
          if (!named) return { offline: offlineOnly };
          const topic = bodyTopic(named);
          if (offlineOnly) return readOfflineBody(scope, topic, combined);
          let body: Body | undefined;
          try {
            body = await readLiveBody(service, named, combined);
          } catch (error) {
            combined.throwIfAborted();
            if (!isExplainerTransportFailure(error)) throw error;
            return readOfflineBody(scope, topic, combined);
          }
          combined.throwIfAborted();
          if (body)
            await writeMobileOfflineSnapshot(scope, topic, JSON.stringify(body)).catch(
              () => undefined,
            );
          else await deleteMobileOfflineSnapshot(scope, topic);
          combined.throwIfAborted();
          return { body, offline: false };
        })) ?? { offline: false }
      );
    },
    enabled: !!accountId,
    networkMode: "always",
    retry: false,
    gcTime: 0,
  });
}
