import { followUpListSchema, followUpSchema, type FollowUp } from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { hostRelayAccount } from "../desktop/host-relay-account.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopEnvironments } from "../desktop/use-desktop.ts";
import { browserRelayAccount } from "../environment/remote-connection.ts";
import { canUseWebLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { resolveFollowUpDevice } from "./explainer-device-trust.ts";
import {
  authorizedFollowUpAccess,
  followUpQueueRequest,
  writeFollowUp,
  type QueueChange,
} from "./explainer-follow-up-requests.ts";
import { explainerSharingScope } from "./use-explainer-sharing.ts";

export { resolveVersionOrigin } from "./explainer-follow-up-requests.ts";

export function useFollowUpComputers(enabled: boolean) {
  const { host, service } = useAccountScope();
  const bridge = useDesktopBridge();
  const browser = useBrowserAccountEnvironments(enabled && !host ? service : undefined);
  const desktop = useDesktopEnvironments(enabled && host);
  const computers = (host ? desktop : browser).data?.environments ?? [];
  const relay = host ? bridge && hostRelayAccount(bridge) : service && browserRelayAccount(service);
  return { service, relay, computers };
}

export type FollowUpComputer = ReturnType<typeof useFollowUpComputers>["computers"][number];

function followUpDeviceQueryOptions(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer | undefined,
) {
  const { service, relay } = directory;
  const { origin, accountId, lease } = access;
  return {
    queryKey: queryKeys.service(
      origin ?? "",
      "explainer-follow-up-trust",
      accountId ?? "",
      computer?.id ?? "",
      computer?.online ?? false,
      computer?.generation ?? "",
    ),
    enabled: Boolean(service && relay && origin && accountId && computer && lease),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      computer ? resolveFollowUpDevice(access, directory, computer, signal) : Promise.resolve(null),
  };
}

export function useFollowUpDevice(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer | undefined,
) {
  return useQuery(followUpDeviceQueryOptions(access, directory, computer));
}

export function useFollowUpReplyDevices(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computers: readonly FollowUpComputer[],
): ReadonlyMap<string, CryptoKeyPair | null> {
  const results = useQueries({
    queries: computers.map((computer) => followUpDeviceQueryOptions(access, directory, computer)),
  });
  const map = new Map<string, CryptoKeyPair | null>();
  computers.forEach((computer, index) => {
    const data = results[index]?.data;
    if (data !== undefined) map.set(computer.id, data);
  });
  return map;
}

export function useExplainerFollowUps(access: ReturnType<typeof useExplainerAccess>, id: string) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.service(
    access.origin ?? "",
    "explainer-follow-ups",
    access.accountId ?? "",
    id,
  );
  const list = useQuery({
    queryKey,
    enabled: Boolean(access.enabled && access.transport),
    staleTime: 10_000,
    refetchInterval: 10_000,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await followUpQueueRequest(authorizedFollowUpAccess(access), id, { signal });
      if (!response.ok) throw new Error("Couldn't open follow-ups.");
      return followUpListSchema.parse(await response.json());
    },
  });
  function updateFollowUpCache(item: FollowUp) {
    if (!access.lease || !canUseWebLease(access.lease)) return;
    queryClient.setQueryData(queryKey, (prior: { items: FollowUp[] } | undefined) => {
      const items = prior?.items ?? [];
      return {
        items: [...items.filter(({ followUpId }) => followUpId !== item.followUpId), item].sort(
          (a, b) => a.createdAt - b.createdAt,
        ),
      };
    });
    void queryClient.invalidateQueries({ queryKey });
  }
  const mutation = useMutation({
    mutationFn: (change: QueueChange) =>
      writeFollowUp(authorizedFollowUpAccess(access), id, change),
    onSuccess: updateFollowUpCache,
    retry: false,
  });
  const markRead = useMutation({
    mutationFn: async (followUpId: string) => {
      const response = await followUpQueueRequest(authorizedFollowUpAccess(access), id, {
        suffix: `/${followUpId}/read`,
        body: {},
      });
      if (!response.ok) throw new Error("Couldn't mark follow-up as read.");
      return followUpSchema.parse(await response.json());
    },
    onSuccess: updateFollowUpCache,
    retry: false,
  });
  const postComment = useMutation({
    mutationFn: async ({ followUpId, threadId }: { followUpId: string; threadId: string }) => {
      const response = await followUpQueueRequest(authorizedFollowUpAccess(access), id, {
        suffix: `/${followUpId}/post-comment`,
        body: { threadId },
      });
      if (!response.ok) throw new Error("Couldn't post this answer to the comment.");
      return followUpSchema.parse(await response.json());
    },
    onSuccess: (item) => {
      updateFollowUpCache(item);
      void queryClient.invalidateQueries({ queryKey: explainerSharingScope(access) });
    },
    retry: false,
  });
  return { list, mutation, markRead, postComment };
}
