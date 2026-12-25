import { and, eq, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import type { EnvironmentOrigin } from "../contract.ts";
import { environmentLinks, linkGeneration } from "./schema.ts";

// The place of a computer in an Account (ADR-0100): at most one active link has it per `installed` host key, and per
// `development` host key and label. The unique indexes of `environment_links` enforce the same rule.

export type RelayDatabase = DrizzleD1Database<Record<string, unknown>>;

/** A link that is already fenced and marked unlinking, to be removed in the batch that gives its place away. */
export interface PredecessorLink {
  environmentId: string;
  generation: string;
}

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

/** A place as values, or as the columns of a row in the same query. */
interface PlaceColumns {
  accountId: string | SQL;
  originKind: string | SQL;
  hostKey: string | SQL | null;
  originLabel: string | SQL | null;
}

/** The place of the row with this alias. */
export function placeOf(alias: string): PlaceColumns {
  const row = sql.raw(alias);
  return {
    accountId: sql`${row}.account_id`,
    originKind: sql`${row}.origin_kind`,
    hostKey: sql`${row}.host_key`,
    originLabel: sql`${row}.origin_label`,
  };
}

/** Whether the row with this alias is a link of that computer, with or without its place. */
export function isAtPlace(alias: string, place: PlaceColumns): SQL<boolean> {
  const row = placeOf(alias);
  // Cloud links have no host key, and `= null` matches nothing.
  return sql<boolean>`(${row.accountId} = ${place.accountId} and ${row.originKind} = ${place.originKind}
    and ${row.hostKey} = ${place.hostKey} and ${row.originLabel} is ${place.originLabel})`;
}

/** Whether the row with this alias is the one active link that has the place. */
export function hasPlace(alias: string, place: PlaceColumns): SQL<boolean> {
  const row = sql.raw(alias);
  return sql<boolean>`(${isAtPlace(alias, place)} and not ${row}.origin_conflict and not ${row}.unlinking)`;
}

/** Whether another Environment has the place of `origin`. */
export function placeTaken(
  self: { accountId: string; environmentId: string },
  origin: EnvironmentOrigin,
): SQL<boolean> {
  const place = { accountId: self.accountId, ...toOriginColumns(origin) };
  return sql<boolean>`exists (
    select 1 from ${environmentLinks} as holder
    where ${hasPlace("holder", place)} and holder.environment_id <> ${self.environmentId}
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
