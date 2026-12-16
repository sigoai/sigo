import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { z } from "zod";

import { Button } from "../../ui/button.tsx";
import { cn } from "../../ui/lib/utils.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { TERMINAL_TYPED } from "../workbench/terminal-typed.ts";
import { ExplainerPublicationConsentCard } from "./explainer-publication-consent-card.tsx";
import {
  PUBLICATION_CONSENT_DECISION_PATH,
  PUBLICATION_CONSENT_PATH,
  publicationConsentSchema,
  type ConsentChoice,
} from "./explainer-publication-consent-proto.ts";
import { useExplainerCornerPlacement } from "./use-explainer-corner-placement.ts";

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

function ConfirmCard({
  client,
  pending,
  compact = false,
}: {
  client: EnvironmentClient;
  pending: Pending;
  compact?: boolean;
}) {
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
      compact={compact}
    />
  );
}

export function ExplainerPublicationConsentCorner({
  client,
  coreId,
  address,
  viewport,
  fallback,
}: {
  client: EnvironmentClient;
  coreId: string;
  address: string;
  viewport: RefObject<HTMLElement | null>;
  fallback: ReactNode;
}) {
  const pending = useExplainerPublicationConsent(client);
  const [dismissed, setDismissed] = useState<string>();
  const id = pending?.id;
  const current = pending?.terminalCoreId === coreId && pending.terminalAddress === address;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !id || !current) return;
    const dismiss = () => setDismissed(id);
    element.addEventListener(TERMINAL_TYPED, dismiss);
    return () => element.removeEventListener(TERMINAL_TYPED, dismiss);
  }, [viewport, id, current]);
  if (!pending || !current || dismissed === id) return fallback;
  return (
    <TerminalConsentCard key={pending.id} client={client} pending={pending} viewport={viewport} />
  );
}

function TerminalConsentCard({
  client,
  pending,
  viewport,
}: {
  client: EnvironmentClient;
  pending: Pending;
  viewport: RefObject<HTMLElement | null>;
}) {
  const corner = useRef<HTMLDivElement>(null);
  const placement = useExplainerCornerPlacement(viewport, corner);
  return (
    <div
      ref={corner}
      data-slot="explainer-publication-consent-corner"
      style={{ bottom: placement?.bottom }}
      className={cn(
        "absolute end-shell-gap bottom-shell-gap z-10 w-85 max-w-[calc(100%-var(--shell-gap))]",
        !placement && "invisible",
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
    >
      <ConfirmCard client={client} pending={pending} compact={placement?.compact ?? false} />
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
