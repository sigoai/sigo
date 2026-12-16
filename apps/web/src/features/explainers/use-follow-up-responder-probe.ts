import {
  followUpResponderProbePath,
  followUpResponderProbeResponseSchema,
  type ExplainerOrigin,
  type FollowUpResponderProbeResponse,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { environmentClient } from "../environment/environment-api.ts";
import { canUseWebLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import type { FollowUpComputer, useFollowUpComputers } from "./use-explainer-follow-ups.ts";

export function useFollowUpResponderProbe(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer | undefined,
  origin: ExplainerOrigin | undefined,
  enabled: boolean,
) {
  const { service, relay } = directory;
  const { origin: serviceOrigin, accountId, lease } = access;
  const terminal = origin?.terminal;
  const conversation = origin?.conversation;
  const matchesOrigin = Boolean(
    enabled &&
    service &&
    relay &&
    serviceOrigin &&
    accountId &&
    lease &&
    computer?.online &&
    origin?.environmentId === computer.id &&
    terminal &&
    conversation,
  );
  return useQuery({
    queryKey: queryKeys.service(
      serviceOrigin ?? "",
      "explainer-follow-up-responder",
      accountId ?? "",
      computer?.id ?? "",
      terminal?.coreId ?? "",
      terminal?.address ?? "",
      conversation?.agent ?? "",
      conversation?.id ?? "",
    ),
    enabled: matchesOrigin,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<FollowUpResponderProbeResponse | null> => {
      if (
        !service ||
        !relay ||
        !lease ||
        !canUseWebLease(lease) ||
        !computer ||
        !terminal ||
        !conversation
      )
        return null;
      const client = environmentClient({
        via: "relay",
        service,
        account: relay,
        environmentId: computer.id,
      });
      const release = client.retainRoute?.();
      try {
        const response = await client.api.post(followUpResponderProbePath, {
          json: {
            coreId: terminal.coreId,
            terminalAddress: terminal.address,
            agent: conversation.agent,
            conversationId: conversation.id,
          },
          signal: AbortSignal.any([signal, lease.signal, AbortSignal.timeout(6_000)]),
          retry: 0,
          timeout: 6_000,
          throwHttpErrors: false,
        });
        if (!response.ok) return null;
        const value: unknown = await response.json().catch(() => undefined);
        const parsed = followUpResponderProbeResponseSchema.safeParse(value);
        return parsed.success ? parsed.data : null;
      } finally {
        release?.();
      }
    },
  });
}
