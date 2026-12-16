import {
  EXPLAINER_SHARE_AUDIENCES_PATH,
  explainerShareAudiencesSchema,
  explainerSharePath,
  explainerShareSchema,
  sharedExplainerListSchema,
  sharedExplainersPath,
  sharedExplainerVersionSchema,
  type ExplainerShare,
  type SharedExplainerVersion,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";

import { canUseWebLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { explainerShareCollection } from "./explainer-share-replica.ts";

type Access = ReturnType<typeof useExplainerAccess>;
type ShareTarget = Pick<ExplainerShare, "workspaceId" | "projectId"> | null;

export function explainerSharingScope(access: Access) {
  return queryKeys.service(access.origin ?? "", "explainer-shares", access.accountId ?? "");
}

export async function requestExplainerSharing(
  access: Access,
  path: string,
  signal?: AbortSignal,
  payload?: unknown,
) {
  const { transport, lease } = access;
  if (!transport || !lease || !canUseWebLease(lease)) throw new Error("Sign in to read Explainers");
  const response = await transport.fetch(
    new Request(new URL(path, transport.origin), {
      signal: signal ?? null,
      ...(payload !== undefined && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    }),
  );
  if (signal?.aborted || !canUseWebLease(lease)) throw new Error("Sign in to read Explainers");
  return response;
}

export function useExplainerShare(access: Access, id: string, ifUnshared = false) {
  const queryClient = useQueryClient();
  const queryKey = [...explainerSharingScope(access), "owner", id];
  const sharing = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await requestExplainerSharing(access, explainerSharePath(id), signal);
      if (!response.ok) throw new Error("Could not check sharing");
      return explainerShareSchema.nullable().parse(await response.json());
    },
    enabled: access.enabled,
    retry: false,
    refetchInterval: 10_000,
  });
  const update = useMutation({
    mutationFn: async (target: ShareTarget) => {
      const response = await requestExplainerSharing(
        access,
        explainerSharePath(id),
        undefined,
        target ? { ...target, ...(ifUnshared && { ifUnshared: true }) } : { workspaceId: null },
      );
      if (!response.ok) throw new Error("Could not confirm sharing");
      return explainerShareSchema.nullable().parse(await response.json());
    },
    onSuccess: (state) => queryClient.setQueryData(queryKey, state),
    onSettled: () => queryClient.invalidateQueries({ queryKey: explainerSharingScope(access) }),
  });
  return { sharing, update };
}

export function useExplainerShareAudiences(access: Access, enabled: boolean) {
  return useQuery({
    queryKey: [...explainerSharingScope(access), "audiences"],
    queryFn: async ({ signal }) => {
      const response = await requestExplainerSharing(
        access,
        EXPLAINER_SHARE_AUDIENCES_PATH,
        signal,
      );
      if (!response.ok) throw new Error("Could not load sharing audiences");
      return explainerShareAudiencesSchema.parse(await response.json());
    },
    enabled: access.enabled && enabled,
    retry: false,
    refetchInterval: 10_000,
  });
}

export function useShareProjects(access: Access, id: string, workspaceId: string | undefined) {
  return useQuery({
    queryKey: [...explainerSharingScope(access), "projects", workspaceId ?? ""],
    queryFn: async ({ signal }) => {
      const response = await requestExplainerSharing(
        access,
        `${explainerSharePath(id)}?${new URLSearchParams({ projects: workspaceId ?? "" })}`,
        signal,
      );
      if (!response.ok) throw new Error("Could not load Project choices");
      return z.array(z.object({ id: z.uuid(), name: z.string() })).parse(await response.json());
    },
    enabled: access.enabled && Boolean(workspaceId),
    retry: false,
  });
}

export function useSharedExplainers(access: Access, workspaceId?: string, enabled = true) {
  return useQuery({
    queryKey: [...explainerSharingScope(access), "list", workspaceId ?? ""],
    queryFn: async ({ signal }) => {
      const response = await requestExplainerSharing(
        access,
        sharedExplainersPath(workspaceId),
        signal,
      );
      if (response.status === 404) return { items: [] };
      if (!response.ok) throw new Error("Could not load shared Explainers");
      return sharedExplainerListSchema.parse(await response.json());
    },
    enabled: access.enabled && enabled,
    gcTime: 0,
    retry: false,
    refetchInterval: 5_000,
    refetchOnMount: "always",
  });
}

export class ExplainerCopyPending extends Error {}

export function useSharedExplainer(
  access: Access,
  workspaceId: string,
  entryId: string,
  version?: number,
  enabled = true,
) {
  const key = [...explainerSharingScope(access), "body", workspaceId, entryId, version ?? "latest"];
  return useQuery({
    queryKey: key,
    queryFn: async ({ signal, client }) => {
      const path = sharedExplainersPath(workspaceId, entryId);
      const cached = client.getQueryData<SharedExplainerVersion | null>(key);
      const url = version
        ? `${path}?version=${version}`
        : cached
          ? `${path}?${new URLSearchParams({
              known: String(cached.version),
              ...(cached.formerMember && { copy: "1", project: cached.projectId ?? "" }),
            })}`
          : path;
      const response = await requestExplainerSharing(access, url, signal);
      if (response.status === 204 && cached) return cached;
      if (response.status === 404) return null;
      if (response.status === 503) {
        const result = z.object({ code: z.string() }).safeParse(await response.json());
        if (result.success && result.data.code === "COPY_PENDING") throw new ExplainerCopyPending();
      }
      if (!response.ok) throw new Error("Could not open this Explainer");
      return sharedExplainerVersionSchema.parse(await response.json());
    },
    enabled: access.enabled && enabled,
    gcTime: 0,
    retry: false,
    refetchInterval: version ? false : 5_000,
    refetchOnMount: "always",
    refetchOnReconnect: "always",
  });
}

export function useRemoveSharedExplainer(access: Access, workspaceId: string, entryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const response = await requestExplainerSharing(
        access,
        sharedExplainersPath(workspaceId, entryId),
        undefined,
        {},
      );
      if (!response.ok && response.status !== 404) throw new Error("Could not remove sharing");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: explainerSharingScope(access) }),
  });
}

export function useSetExplainerCopyProject(access: Access, workspaceId: string, entryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (projectId: string | null) => {
      const response = await requestExplainerSharing(
        access,
        sharedExplainersPath(workspaceId, entryId),
        undefined,
        { projectId },
      );
      if (!response.ok) throw new Error("Could not change Project");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: explainerSharingScope(access) }),
  });
}

export function useLiveExplainerSharing(
  access: Access,
  session: WorkspaceSyncSession | null | undefined,
  workspaceId: string,
  entryId: string | undefined,
) {
  const queryClient = useQueryClient();
  const { origin, accountId } = access;
  useEffect(() => {
    if (!session || !origin || !accountId) return;
    const collection = session.getCollection(explainerShareCollection);
    const key = queryKeys.service(origin, "explainer-shares", accountId);
    let present = Boolean(entryId && collection.list().some(({ id }) => id === entryId));
    return collection.subscribe(() => {
      const next = Boolean(entryId && collection.list().some(({ id }) => id === entryId));
      if (present && !next) {
        queryClient.setQueryData([...key, "comments", workspaceId, entryId], null);
        queryClient.setQueriesData({ queryKey: [...key, "body", workspaceId, entryId] }, null);
      }
      present = next;
      void queryClient.invalidateQueries({ queryKey: key }, { cancelRefetch: false });
    });
  }, [accountId, entryId, origin, queryClient, session, workspaceId]);
}
