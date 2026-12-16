import { readExplainerBody, writeExplainerBody } from "@sigo/explainers/client";
import {
  EXPLAINERS_PATH,
  explainerVersionSchema,
  type ExplainerVersion,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { canUseWebLease, withWebSnapshotLock } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";

type BodyResult =
  | { kind: "loaded"; body: ExplainerVersion; cached: boolean }
  | { kind: "offline" }
  | { kind: "denied" }
  | { kind: "unavailable" };

export function useExplainerBody(
  { enabled, transport, accountId, lease }: ReturnType<typeof useExplainerAccess>,
  id: string,
  version: number | undefined,
  historical = false,
) {
  const origin = transport?.origin;
  return useQuery({
    queryKey: queryKeys.service(
      origin ?? "",
      "explainer-body",
      accountId ?? "",
      id,
      version ?? 0,
      historical,
    ),
    queryFn: async ({ signal }): Promise<BodyResult> => {
      if (!transport || !accountId || !version || !lease || !canUseWebLease(lease)) {
        return { kind: "unavailable" };
      }
      const scope = { origin: transport.origin, accountId };
      const key = { id, version };
      const url = new URL(`${EXPLAINERS_PATH}/${id}/versions/${version}`, transport.origin);
      const requestSignal = AbortSignal.any([signal, lease.signal, AbortSignal.timeout(8000)]);
      const response = await transport
        .fetch(new Request(url, { signal: requestSignal }))
        .catch(() => undefined);
      if (signal.aborted || !canUseWebLease(lease)) return { kind: "unavailable" };
      if (response?.ok) {
        const body = explainerVersionSchema.parse(await response.json());
        if (body.id !== id || body.version !== version) return { kind: "unavailable" };
        if (signal.aborted || !canUseWebLease(lease)) return { kind: "unavailable" };
        if (!historical)
          await withWebSnapshotLock(scope.origin, async () => {
            if (!signal.aborted && canUseWebLease(lease)) await writeExplainerBody(scope, body);
          }).catch(() => undefined);
        if (signal.aborted || !canUseWebLease(lease)) return { kind: "unavailable" };
        return { kind: "loaded", body, cached: false };
      }
      if (response?.status === 401 || response?.status === 404) return { kind: "denied" };
      if (historical) return { kind: "unavailable" };
      const cached = await withWebSnapshotLock(scope.origin, async () => {
        if (!signal.aborted && canUseWebLease(lease)) return readExplainerBody(scope, key);
      }).catch(() => undefined);
      if (signal.aborted || !canUseWebLease(lease)) return { kind: "unavailable" };
      if (cached) return { kind: "loaded", body: cached, cached: true };
      return response ? { kind: "unavailable" } : { kind: "offline" };
    },
    enabled: Boolean(enabled && transport && accountId && version),
    networkMode: "always",
    retry: false,
    gcTime: 0,
  });
}
