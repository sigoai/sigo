import { and, eq, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import type { EnvironmentOrigin } from "../contract.ts";
import { environmentLinks } from "./schema.ts";

// The place of a computer in an Account (ADR-0100): at most one active link has it per `installed` host key, and per
// `development` host key and label. The unique indexes of `environment_links` enforce the same rule.

export type RelayDatabase = DrizzleD1Database<Record<string, unknown>>;

/** A link that is already fenced and marked unlinking, to be removed in the batch that gives its place away. */
export interface PredecessorLink {
  environmentId: string;
  generation: string;
}

// Rows created before generation was introduced use the original persisted link timestamp.
export const linkGeneration: SQL<string> = sql<string>`coalesce(${environmentLinks.generation}, 'legacy-' || ${environmentLinks.linkedAt})`;

export function toOriginColumns(origin: EnvironmentOrigin): {
  originKind: EnvironmentOrigin["kind"];
  hostKey: string | null;
  originLabel: string | null;
} {
  return {
    originKind: origin.kind,
    hostKey: origin.kind === "cloud" ? null : origin.hostKey,
    originLabel: origin.kind === "development" ? origin.label : null,
  };
}

/** Whether another Environment has the place of `origin`. */
export function placeTaken(
  self: { accountId: string; environmentId: string },
  origin: EnvironmentOrigin,
): SQL<boolean> {
  const { originKind, hostKey, originLabel } = toOriginColumns(origin);
  // Cloud links have no host key, and `= null` matches nothing.
  return sql<boolean>`exists (
    select 1 from ${environmentLinks} as holder
    where holder.account_id = ${self.accountId} and holder.environment_id <> ${self.environmentId}
      and holder.origin_kind = ${originKind} and holder.host_key = ${hostKey}
      and holder.origin_label is ${originLabel}
      and not holder.origin_conflict and not holder.unlinking
  )`;
}

/** Selects a link that the Relay has closed and that only waits to be deleted. */
export function releasedLink(accountId: string, link: PredecessorLink): SQL | undefined {
  return and(
    eq(environmentLinks.accountId, accountId),
    eq(environmentLinks.environmentId, link.environmentId),
    eq(linkGeneration, link.generation),
    eq(environmentLinks.unlinking, true),
  );
}

/** Selects the predecessor only once its successor is written, so that a batch never leaves neither of them. */
export function replacedLink(
  successor: { accountId: string; environmentId: string },
  predecessor: PredecessorLink | undefined,
): SQL | undefined {
  if (!predecessor) return sql`false`;
  return and(
    releasedLink(successor.accountId, predecessor),
    sql`exists (
      select 1 from ${environmentLinks} as successor
      where successor.account_id = ${successor.accountId}
        and successor.environment_id = ${successor.environmentId} and not successor.unlinking
    )`,
  );
}
