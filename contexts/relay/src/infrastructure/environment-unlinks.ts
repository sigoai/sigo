import { and, eq, or, sql } from "drizzle-orm";

import {
  hasPlace,
  isAtPlace,
  placeOf,
  releasedLink,
  type RelayDatabase,
} from "./environment-places.ts";
import { environmentLinks, linkGeneration } from "./schema.ts";

/** Block admissions, close every linked generation, then release the links and their dependent rows. */
export async function unlinkAccountEnvironments(
  db: RelayDatabase,
  accountId: string,
  relay: {
    fenceLink(environmentId: string, generation: string): Promise<unknown>;
    disconnectLink(environmentId: string, generation: string): Promise<void>;
  },
): Promise<void> {
  const owned = eq(environmentLinks.accountId, accountId);
  const links = await db
    .select({ environmentId: environmentLinks.environmentId, generation: linkGeneration })
    .from(environmentLinks)
    .where(owned);
  if (links.length === 0) return;
  // The Account deletion marker blocks registrations in the link-creation batch.
  // Match the fenced generations even if a row changes before the cleanup retry.
  // Bound parameters per statement even when a Service raises the link quota.
  const batchSize = 32;
  const scopes = Array.from({ length: Math.ceil(links.length / batchSize) }, (_, index) =>
    and(
      owned,
      or(
        ...links
          .slice(index * batchSize, (index + 1) * batchSize)
          .map(({ environmentId, generation }) =>
            and(eq(environmentLinks.environmentId, environmentId), eq(linkGeneration, generation)),
          ),
      ),
    ),
  );
  await Promise.all(
    links.map(({ environmentId, generation }) => relay.fenceLink(environmentId, generation)),
  );
  for (const scope of scopes)
    await db.update(environmentLinks).set({ unlinking: true }).where(scope);
  await Promise.all(
    links.map(({ environmentId, generation }) => relay.disconnectLink(environmentId, generation)),
  );
  for (const scope of scopes) await db.delete(environmentLinks).where(scope);
  const [remaining] = await db
    .select({ id: environmentLinks.environmentId })
    .from(environmentLinks)
    .where(owned)
    .limit(1);
  if (remaining) throw new Error("Account links changed during deletion.");
}

/** Block new admissions without releasing the link or its quota slot until Relay confirms closure. */
export async function beginEnvironmentUnlink(
  db: RelayDatabase,
  accountId: string,
  environmentId: string,
  generation: string,
): Promise<"disconnect" | "replaced" | "absent"> {
  const owned = and(
    eq(environmentLinks.accountId, accountId),
    eq(environmentLinks.environmentId, environmentId),
  );
  const [updated, rows] = await db.batch([
    db
      .update(environmentLinks)
      .set({ unlinking: true })
      .where(and(owned, eq(linkGeneration, generation)))
      .returning({ environmentId: environmentLinks.environmentId }),
    db
      .select({ environmentId: environmentLinks.environmentId })
      .from(environmentLinks)
      .where(owned),
  ]);
  if (updated.length) return "disconnect";
  return rows.length ? "replaced" : "absent";
}

/**
 * A delayed completion can only delete the generation that Relay acknowledged.
 * A link that was in conflict with it gets its place.
 */
export async function finishEnvironmentUnlink(
  db: RelayDatabase,
  accountId: string,
  environmentId: string,
  generation: string,
): Promise<void> {
  const removedPlace = placeOf("removed");
  // Runs while the removed row is still there: it was in the way unless another link has the place already.
  const nextInConflict = sql`(
    select waiting.environment_id from ${environmentLinks} as removed
    join ${environmentLinks} as waiting on ${isAtPlace("waiting", removedPlace)}
      and waiting.origin_conflict and not waiting.unlinking
    where removed.account_id = ${accountId} and removed.environment_id = ${environmentId} and removed.unlinking
      and not exists (
        select 1 from ${environmentLinks} as holder where ${hasPlace("holder", removedPlace)}
      )
    order by waiting.linked_at limit 1
  )`;
  await db.batch([
    db
      .update(environmentLinks)
      .set({ originConflict: false })
      .where(eq(environmentLinks.environmentId, nextInConflict)),
    db.delete(environmentLinks).where(releasedLink(accountId, { environmentId, generation })),
  ]);
}
