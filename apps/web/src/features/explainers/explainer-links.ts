import type { ExplainerSearchHit } from "@sigo/explainers/contract";
import { z } from "zod";

import { pageHrefOr } from "../account/page-location.ts";
import { workspaceShareUrl } from "../tasks/task-detail-helpers.ts";
import { pageLink, workspaceExplainersLink } from "../workspaces/workspaces-links.ts";

export const EXPLAINER_LIST = "list";

export const explainerSearchSchema = z.object({
  explainers: z
    .union([z.literal(EXPLAINER_LIST), z.uuid()])
    .optional()
    .catch(undefined),
  followUp: z.uuid().optional().catch(undefined),
});

declare module "@tanstack/react-router" {
  interface HistoryState {
    followUpId?: string | undefined;
  }
}

export function explainerLink(id: string = EXPLAINER_LIST, followUpId?: string) {
  return {
    ...pageLink(
      id === EXPLAINER_LIST ? { kind: "explainers" } : { kind: "explainer", explainerId: id },
    ),
    state: { followUpId },
  };
}

export function workspaceExplainerHref(
  address: string,
  explainerId: string,
  serviceOrigin?: string,
): string {
  return workspaceShareUrl(
    pageHrefOr("https://sigo.sh/"),
    { kind: "sharedExplainer", address, explainerId },
    { serviceOrigin },
  );
}

export function closeExplainerLink() {
  return { to: "/", search: {} } as const;
}

const explainerMatchStateSchema = z.object({
  accountId: z.string(),
  origin: z.string(),
  id: z.uuid(),
  version: z.number().int().positive(),
  text: z.string().max(240),
});

declare module "@tanstack/react-router" {
  interface HistoryState {
    explainerMatch?: z.infer<typeof explainerMatchStateSchema> | undefined;
  }
}

export function explainerMatchLink(
  hit: ExplainerSearchHit,
  access: { origin?: string | undefined; accountId?: string | undefined },
  address?: string,
) {
  if (hit.workspaceId && !address) return undefined;
  return {
    ...(address ? workspaceExplainersLink(address, hit.id) : explainerLink(hit.id)),
    state: (previous: object) => ({
      ...previous,
      explainerMatch:
        hit.matchedIn === "body" && access.accountId && access.origin
          ? {
              accountId: access.accountId,
              origin: access.origin,
              id: hit.id,
              version: hit.version,
              text: hit.match,
            }
          : undefined,
    }),
  };
}

export function readExplainerMatch(
  state: unknown,
  id: string,
  access: { origin?: string | undefined; accountId?: string | undefined },
) {
  const result = z.object({ explainerMatch: explainerMatchStateSchema }).safeParse(state);
  const match = result.data?.explainerMatch;
  return match?.id === id && match.origin === access.origin && match.accountId === access.accountId
    ? match
    : undefined;
}
