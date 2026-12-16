import {
  EXPLAINERS_PATH,
  explainerHistorySchema,
  explainerSummarySchema,
  explainerVersionKeySchema,
  type ExplainerSummary,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";

import { toast } from "../../ui/index.ts";
import { canUseWebLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";

type Access = ReturnType<typeof useExplainerAccess>;

async function request<T>(
  access: Access,
  path: string,
  schema: z.ZodType<T>,
  method: "GET" | "POST" | "DELETE",
  input?: object,
  signal?: AbortSignal,
): Promise<T> {
  const { transport, lease } = access;
  if (!transport || !lease || !canUseWebLease(lease)) throw new Error("Explainers are unavailable");
  const response = await transport.fetch(
    new Request(new URL(EXPLAINERS_PATH + path, transport.origin), {
      method,
      signal: AbortSignal.any([
        lease.signal,
        AbortSignal.timeout(8000),
        ...(signal ? [signal] : []),
      ]),
      ...(input && {
        body: JSON.stringify(input),
        headers: { "Content-Type": "application/json" },
      }),
    }),
  );
  if (!response.ok || !canUseWebLease(lease)) throw new Error("Explainer request failed");
  return schema.parse(await response.json());
}

function historyKey(access: Access, id: string, latestVersion?: number) {
  return [
    ...queryKeys.service(access.origin ?? "", "explainer-history", access.accountId ?? "", id),
    ...(latestVersion === undefined ? [] : [latestVersion]),
  ];
}

export function useExplainerHistory(access: Access, id: string, latestVersion: number | undefined) {
  return useQuery({
    queryKey: historyKey(access, id, latestVersion),
    queryFn: ({ signal }) =>
      request(access, `/${id}/history`, explainerHistorySchema, "GET", undefined, signal),
    enabled: Boolean(access.enabled && latestVersion),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
}

export function useRestoreExplainerVersion(access: Access, id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, latestVersion }: { version: number; latestVersion: number }) =>
      request(access, `/${id}/versions/${version}/restore`, explainerVersionKeySchema, "POST", {
        latestVersion,
      }),
    onError: () => toast.error("Could not restore the version"),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: historyKey(access, id) }),
  });
}

export function reportExplainerOpened(access: Access, id: string): Promise<ExplainerSummary> {
  return request(access, `/${id}/open`, explainerSummarySchema, "POST");
}

export function useExplainerDeletion(access: Access) {
  const remove = useMutation({
    mutationFn: (id: string) => request(access, `/${id}`, explainerSummarySchema, "DELETE"),
    onError: () => toast.error("Could not delete the Explainer"),
  });
  const recover = useMutation({
    mutationFn: ({ id, deletedAt }: { id: string; deletedAt: number }) =>
      request(access, `/${id}/restore`, explainerSummarySchema, "POST", { deletedAt }),
    onError: () => toast.error("Could not restore the Explainer"),
  });
  return { remove, recover };
}
