import {
  explainerSharePath,
  explainerShareSchema,
  publicLinkPath,
  publicLinkReviewSchema,
  publicLinkStateSchema,
  publicLinkStatusSchema,
  type PublicLinkCommand,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { WORKSPACES_PATH, workspaceListSchema } from "@sigo/workspaces/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { readServiceSite } from "../account/service-relay.ts";
import { pageUrl } from "../page-links.ts";
import { mobileExplainerRequest, type MobileExplainerAccess } from "./explainer-request.ts";

export function useMobileExplainerShare(
  access: MobileExplainerAccess,
  id: string,
  enabled: boolean,
) {
  const key = queryKeys.service(
    access.service.origin,
    "explainer-share",
    access.accountId,
    access.bearerHash,
    id,
  );
  const path = explainerSharePath(id);
  const client = useQueryClient();
  const share = useQuery({
    queryKey: key,
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: enabled ? 10_000 : false,
    queryFn: async ({ signal }) => {
      const response = await mobileExplainerRequest(access, path, { signal });
      if (!response.ok) throw new Error("Could not check sharing.");
      return explainerShareSchema.nullable().parse(await response.json());
    },
  });
  const destination = useMutation({
    retry: false,
    mutationFn: async (workspaceId: string | null) => {
      if (!enabled) throw new Error("Sharing is unavailable.");
      const payload = workspaceId ? { workspaceId, ifUnshared: true } : { workspaceId };
      const response = await mobileExplainerRequest(access, path, { payload });
      if (!response.ok) throw new Error("Could not confirm sharing.");
      return explainerShareSchema.nullable().parse(await response.json());
    },
    onSuccess: (value) => client.setQueryData(key, value),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return { share, destination };
}

export function useMobileShareWorkspaces(access: MobileExplainerAccess, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.service(
      access.service.origin,
      "explainer-share-workspaces",
      access.accountId,
      access.bearerHash,
    ),
    enabled,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await mobileExplainerRequest(access, WORKSPACES_PATH, {
        signal,
      });
      if (!response.ok) throw new Error("Could not load Workspaces.");
      return workspaceListSchema.parse(await response.json());
    },
  });
}

export class ExplainerPublicReviewConflict extends Error {}

export function useMobilePublicLink(access: MobileExplainerAccess, id: string, enabled: boolean) {
  const key = queryKeys.service(
    access.service.origin,
    "explainer-public-link",
    access.accountId,
    access.bearerHash,
    id,
  );
  const path = publicLinkPath(id);
  const client = useQueryClient();
  const status = useQuery({
    queryKey: key,
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: enabled ? 5000 : false,
    queryFn: async ({ signal }) => {
      const response = await mobileExplainerRequest(access, path, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not check the public link.");
      return publicLinkStatusSchema.parse(await response.json());
    },
  });
  const review = useMutation({
    retry: false,
    mutationFn: async (author: boolean) => {
      if (!enabled) throw new Error("Public review is unavailable.");
      const response = await mobileExplainerRequest(access, path, {
        payload: { action: "review", author },
      });
      if (response.status === 403)
        throw new Error("Sign in again in Sigo to review this Explainer.");
      if (!response.ok) throw new Error("Could not prepare the public preview.");
      return publicLinkReviewSchema.parse(await response.json());
    },
  });
  const change = useMutation({
    retry: false,
    mutationFn: async (payload: Exclude<PublicLinkCommand, { action: "review" }>) => {
      if (!enabled) throw new Error("The public link is unavailable.");
      const response = await mobileExplainerRequest(access, path, { payload });
      if (response.status === 409)
        throw new ExplainerPublicReviewConflict("Review the latest preview before continuing.");
      if (response.status === 422)
        throw new Error("Remove secrets before making this Explainer public.");
      if (response.status === 403)
        throw new Error("Sign in again in Sigo to review this Explainer.");
      if (!response.ok) throw new Error("Could not confirm the public link change.");
      return publicLinkStateSchema.nullable().parse(await response.json());
    },
    onSuccess: (link) =>
      client.setQueryData(key, (current: typeof status.data) => current && { ...current, link }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return { status, review, change };
}

/** The link to an Explainer in the Workspace that it is shared with, once its site and the Workspace are known. */
export function useWorkspaceExplainerLink(
  service: URL,
  audiences: ReturnType<typeof useMobileShareWorkspaces>,
  share: { readonly entryId: string; readonly workspaceId: string } | null | undefined,
) {
  const site = useQuery({
    queryKey: queryKeys.service(service.origin, "service-site"),
    enabled: !!share,
    retry: false,
    staleTime: Infinity,
    queryFn: ({ signal }) => readServiceSite(service, signal),
  });
  const address = audiences.data?.find(({ id }) => id === share?.workspaceId)?.address;
  const href =
    share && address && site.data
      ? pageUrl(site.data, service, {
          kind: "sharedExplainer",
          address,
          explainerId: share.entryId,
        })
      : undefined;
  return {
    href,
    failed: !!share && !href && (audiences.isError || site.isError),
    retry: () => {
      if (audiences.isError) void audiences.refetch();
      if (site.isError) void site.refetch();
    },
  };
}
