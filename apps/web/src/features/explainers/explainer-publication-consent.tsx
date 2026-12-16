import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { z } from "zod";

import { Button } from "../../ui/button.tsx";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { ExplainerPublicationConsentCard } from "./explainer-publication-consent-card.tsx";
import {
  PUBLICATION_CONSENT_DECISION_PATH,
  PUBLICATION_CONSENT_PATH,
  publicationConsentSchema,
  type ConsentChoice,
} from "./explainer-publication-consent-proto.ts";

type Pending = NonNullable<z.infer<typeof publicationConsentSchema>["pending"]>;

function queryKey(client: EnvironmentClient) {
  return queryKeys.environment(environmentKey(client.target), "publication-consent");
}

const noConsent: z.infer<typeof publicationConsentSchema> = {};

export function useExplainerPublicationConsent(
  client: EnvironmentClient,
  enabled = true,
): Pending | undefined {
  const canRead = enabled && !client.access?.signal.aborted;
  const query = useQuery({
    queryKey: queryKey(client),
    async queryFn({ signal }) {
      const response = await client.api.post(PUBLICATION_CONSENT_PATH, {
        signal,
        retry: 0,
        throwHttpErrors: (status) => status !== 404 && status !== 403,
      });
      if (response.status === 404 || response.status === 403) return noConsent;
      return publicationConsentSchema.parse(await response.json());
    },
    enabled: canRead,
    retry: false,
    refetchInterval: 2_500,
  });
  return canRead && !query.isError ? query.data?.pending : undefined;
}

function ConfirmCard({ client, pending }: { client: EnvironmentClient; pending: Pending }) {
  const cache = useQueryClient();
  const decision = useMutation({
    mutationKey: queryKey(client),
    mutationFn: async (choice: ConsentChoice) => {
      await client.api.post(PUBLICATION_CONSENT_DECISION_PATH, {
        json: { id: pending.id, choice },
        retry: 0,
      });
    },
    onSuccess: () => {
      if (client.access?.signal.aborted) return;
      cache.setQueryData(queryKey(client), noConsent);
      return cache.invalidateQueries({ queryKey: queryKey(client) });
    },
  });
  return (
    <ExplainerPublicationConsentCard
      title={pending.title}
      platform={pending.mac ? "Mac" : "Computer"}
      onDecide={decision.mutate}
      busy={decision.isPending}
      failed={decision.isError}
    />
  );
}

export function ExplainerPublicationConsentCorner({
  client,
  coreId,
  address,
  active,
}: {
  client: EnvironmentClient;
  coreId: string;
  address: string;
  active: boolean;
}) {
  const pending = useExplainerPublicationConsent(client, active);
  if (!pending || pending.terminalCoreId !== coreId || pending.terminalAddress !== address)
    return null;
  return (
    <div className="pointer-events-auto absolute end-4 bottom-4 z-10 w-85 max-w-[calc(100%_-_var(--spacing)_*_8)]">
      <ConfirmCard key={pending.id} client={client} pending={pending} />
    </div>
  );
}

export function ExplainerPublicationConsentInboxRow({
  client,
  pending,
}: {
  client: EnvironmentClient;
  pending: Pending;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex min-w-0 items-center justify-between gap-2 rounded-row px-2">
        <span className="truncate text-body-sm font-medium">{pending.title}</span>
        <Button
          type="button"
          variant="ghost"
          size="small"
          className="text-status-attention"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          Confirm
        </Button>
      </div>
      {expanded && <ConfirmCard client={client} pending={pending} />}
    </div>
  );
}
