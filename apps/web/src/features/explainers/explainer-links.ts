import type { ExplainerSearchHit } from "@sigo/explainers/contract";
import { z } from "zod";

import { pageHrefOr } from "../account/page-location.ts";
import { workspaceExplainersLink } from "../workspaces/workspaces-links.ts";

export const EXPLAINER_LIST = "list";

export const explainerSearchSchema = z.object({
  explainers: z
    .union([z.literal(EXPLAINER_LIST), z.uuid()])
    .optional()
    .catch(undefined),
  followUp: z.uuid().optional().catch(undefined),
});

export function explainerLink(id: string = EXPLAINER_LIST, followUpId?: string) {
  return {
    to: ".",
    search: ({ core, service, space }: Record<string, unknown>) => ({
      core: typeof core === "string" ? core : undefined,
      service: typeof service === "string" ? service : undefined,
      space: typeof space === "string" ? space : undefined,
      explainers: id,
      followUp: followUpId,
    }),
  } as const;
}

export function workspaceExplainerHref(
  workspaceId: string,
  entryId: string,
  service?: string,
): string {
  const url = new URL("/", pageHrefOr("https://sigo.sh/"));
  if (url.protocol !== "https:" && url.protocol !== "http:") url.href = "https://sigo.sh/";
  if (service) url.searchParams.set("service", service);
  url.searchParams.set("workspaces", workspaceId);
  url.searchParams.set("tab", "explainers");
  url.searchParams.set("sharedExplainer", entryId);
  return url.href;
}

export function closeExplainerLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...previous,
      explainers: undefined,
      followUp: undefined,
    }),
  } as const;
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
) {
  return {
    ...(hit.workspaceId ? workspaceExplainersLink(hit.workspaceId, hit.id) : explainerLink(hit.id)),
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
