import { and, count, eq, or, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  environmentOriginSchema,
  type ChannelKeyCertificate,
  type EnvironmentOrigin,
  type RelayLink,
} from "../contract.ts";
import {
  MAX_NAME_ROUNDS,
  nameIsFree,
  namesAfterReport,
  readLinkNames,
  type LinkNames,
} from "./environment-names.ts";
import { environmentLinks, linkGeneration } from "./schema.ts";

export const MAX_ENVIRONMENTS = 32;

export type RelayDatabase = DrizzleD1Database<Record<string, unknown>>;

export type LinkResult =
  | "linked"
  | "other_account"
  | "key_changed"
  | "quota_reached"
  | "unlink_pending"
  | "link_pending"
  | "account_unavailable";

/**
 * Registers an environment-to-account link. Quota check and insert happen in a single statement,
 * combined with the update and read-back in one D1 batch (implicit transaction) so concurrent registrations cannot exceed quota.
 * Re-registering an environment already linked to this account with the same key updates the reported name, the origin, and any newer certificate without consuming new quota.
 * The Account eligibility predicate is also checked in the batch so a previously authenticated request cannot register during deletion.
 */
export async function linkEnvironment(
  db: RelayDatabase,
  input: LinkInput,
  now: Date = new Date(),
): Promise<LinkResult> {
  for (let round = 0; round < MAX_NAME_ROUNDS; round += 1) {
    const { current, taken } = await readLinkNames(db, input.accountId, input.environmentId);
    const names = namesAfterReport(current, input.name ?? null, taken);
    const result = await linkWithNames(db, input, current?.name ?? null, names, now);
    if (result !== "name_taken") return result;
  }
  throw new Error("Could not settle on a name for the computer.");
}

interface LinkInput {
  accountId: string;
  environmentId: string;
  publicKey: string;
  origin: EnvironmentOrigin;
  /** The default name that the daemon reports. */
  name?: string;
  channelKeyCertificate?: ChannelKeyCertificate;
  quota?: number;
  accountCanLink?: SQL<boolean>;
  publishLink?: (link: RelayLink) => Promise<boolean>;
}

async function linkWithNames(
  db: RelayDatabase,
  input: LinkInput,
  currentName: string | null,
  names: LinkNames,
  now: Date,
): Promise<LinkResult | "name_taken"> {
  const {
    accountId,
    environmentId,
    publicKey,
    origin,
    channelKeyCertificate,
    quota = MAX_ENVIRONMENTS,
    accountCanLink = sql<boolean>`true`,
    publishLink,
  } = input;
  const originColumns = toOriginColumns(origin);
  const nameFree = nameIsFree(db, accountId, environmentId, names.name);
  const used = db
    .select({ value: count() })
    .from(environmentLinks)
    .where(eq(environmentLinks.accountId, accountId));
  const owned = and(
    eq(environmentLinks.environmentId, environmentId),
    eq(environmentLinks.accountId, accountId),
    eq(environmentLinks.publicKey, publicKey),
    eq(environmentLinks.unlinking, false),
    accountCanLink,
  );
  const [, , rows, [account]] = await db.batch([
    db
      .update(environmentLinks)
      .set({
        // A rename that arrives after the names were read stays.
        name: sql`case when ${environmentLinks.name} is ${currentName} then ${names.name} else ${environmentLinks.name} end`,
        defaultName: names.defaultName,
        userName: sql`coalesce(${environmentLinks.userName}, ${names.userName})`,
        ...originColumns,
        ...(channelKeyCertificate && {
          channelKeyCertificate: sql`case when ${newerCertificate(channelKeyCertificate)}
            then ${JSON.stringify(channelKeyCertificate)}
            else ${environmentLinks.channelKeyCertificate} end`,
        }),
      })
      .where(and(owned, nameFree)),
    db
      .insert(environmentLinks)
      .select(
        db
          .select({
            environmentId: sql`${environmentId}`.as("environment_id"),
            accountId: sql`${accountId}`.as("account_id"),
            publicKey: sql`${publicKey}`.as("public_key"),
            name: sql`${names.name}`.as("name"),
            defaultName: sql`${names.defaultName}`.as("default_name"),
            userName: sql`${names.userName}`.as("user_name"),
            linkedAt: sql`${now.getTime()}`.as("linked_at"),
            generation: sql`${crypto.randomUUID()}`.as("generation"),
            unlinking: sql`false`.as("unlinking"),
            channelKeyCertificate: sql`${
              channelKeyCertificate ? JSON.stringify(channelKeyCertificate) : null
            }`.as("channel_key_certificate"),
            originKind: sql`${originColumns.originKind}`.as("origin_kind"),
            hostKey: sql`${originColumns.hostKey}`.as("host_key"),
            originLabel: sql`${originColumns.originLabel}`.as("origin_label"),
          })
          .from(sql`(select 1)`)
          .where(and(sql`(${used}) < ${quota}`, accountCanLink, nameFree)),
      )
      .onConflictDoNothing({ target: environmentLinks.environmentId }),
    db
      .select({
        accountId: environmentLinks.accountId,
        publicKey: environmentLinks.publicKey,
        generation: linkGeneration,
        unlinking: environmentLinks.unlinking,
      })
      .from(environmentLinks)
      .where(eq(environmentLinks.environmentId, environmentId)),
    db
      // D1 returns a batch row by column name, so both need one.
      .select({
        allowed: sql<number>`${accountCanLink}`.as("allowed"),
        nameFree: sql<number>`${nameFree}`.as("name_free"),
      })
      .from(sql`(select 1)`),
  ]);
  if (!account?.allowed) return "account_unavailable";
  if (!account.nameFree) return "name_taken";
  const link = rows[0];
  if (!link) return "quota_reached";
  // An environment belongs to only one account and cannot be re-linked with a different key.
  if (link.accountId !== accountId) return "other_account";
  if (link.publicKey !== publicKey) return "key_changed";
  if (link.unlinking) return "unlink_pending";
  if (publishLink) {
    try {
      if (!(await publishLink(link))) return "unlink_pending";
    } catch {
      return "link_pending";
    }
  }
  return "linked";
}

function toOriginColumns(origin: EnvironmentOrigin) {
  return {
    originKind: origin.kind,
    hostKey: origin.kind === "cloud" ? null : origin.hostKey,
    originLabel: origin.kind === "development" ? origin.label : null,
  };
}

/** Replace the origin columns of a selected row with the EnvironmentOrigin that they hold. */
function withOrigin<Row extends object>({
  originKind,
  hostKey,
  originLabel,
  ...row
}: Row & { originKind: string | null; hostKey: string | null; originLabel: string | null }) {
  const origin =
    originKind === null
      ? undefined
      : environmentOriginSchema.parse({
          kind: originKind,
          ...(hostKey !== null && { hostKey }),
          ...(originLabel !== null && { label: originLabel }),
        });
  return { ...row, origin };
}

/** Record the origin of an active, still-current link. Returns false when that generation is gone or unlinking. */
export async function recordEnvironmentOrigin(
  db: RelayDatabase,
  link: { accountId: string; environmentId: string; generation: string },
  origin: EnvironmentOrigin,
): Promise<boolean> {
  const updated = await db
    .update(environmentLinks)
    .set(toOriginColumns(origin))
    .where(
      and(
        eq(environmentLinks.environmentId, link.environmentId),
        eq(environmentLinks.accountId, link.accountId),
        eq(linkGeneration, link.generation),
        eq(environmentLinks.unlinking, false),
      ),
    )
    .returning({ environmentId: environmentLinks.environmentId });
  return updated.length > 0;
}

export async function listEnvironmentLinks(
  db: RelayDatabase,
  accountId: string,
): Promise<string[]> {
  const rows = await db
    .select({ environmentId: environmentLinks.environmentId })
    .from(environmentLinks)
    .where(eq(environmentLinks.accountId, accountId))
    .orderBy(environmentLinks.linkedAt);
  return rows.map((row) => row.environmentId);
}

function newerCertificate(certificate: ChannelKeyCertificate) {
  return sql`coalesce(json_extract(${environmentLinks.channelKeyCertificate}, '$.notAfter'), 0) < ${certificate.notAfter}`;
}

/** Update an active, still-current link. A delayed certificate cannot roll back a rotation. */
export async function rotateEnvironmentChannelKey(
  db: RelayDatabase,
  certificate: ChannelKeyCertificate,
  link: { generation: string; publicKey: string },
): Promise<void> {
  await db
    .update(environmentLinks)
    .set({ channelKeyCertificate: JSON.stringify(certificate) })
    .where(
      and(
        eq(environmentLinks.environmentId, certificate.environmentId),
        eq(environmentLinks.publicKey, link.publicKey),
        eq(linkGeneration, link.generation),
        eq(environmentLinks.unlinking, false),
        newerCertificate(certificate),
      ),
    );
}

export interface AccountEnvironment {
  environmentId: string;
  name: string | null;
  publicKey: string;
  linkedAt: Date;
  channelKeyCertificate: string | null;
  /** Persisted link instance; its strong ETag guards DELETE. */
  generation: string;
  unlinking: boolean;
  /** Undefined for a link from before origins that has not reported one yet. */
  origin: EnvironmentOrigin | undefined;
}

/** List environments linked to an account, ordered by link time. */
export async function listAccountEnvironments(
  db: RelayDatabase,
  accountId: string,
): Promise<AccountEnvironment[]> {
  const rows = await db
    .select({
      environmentId: environmentLinks.environmentId,
      name: environmentLinks.name,
      publicKey: environmentLinks.publicKey,
      linkedAt: environmentLinks.linkedAt,
      channelKeyCertificate: environmentLinks.channelKeyCertificate,
      generation: linkGeneration,
      unlinking: environmentLinks.unlinking,
      originKind: environmentLinks.originKind,
      hostKey: environmentLinks.hostKey,
      originLabel: environmentLinks.originLabel,
    })
    .from(environmentLinks)
    .where(eq(environmentLinks.accountId, accountId))
    .orderBy(environmentLinks.linkedAt);
  return rows.map(withOrigin);
}

/** Look up a link by environment ID: owning account and registered environment public key. The Relay uses this to identify Host daemon's key and the browser's account. */
export async function findEnvironmentLink(
  db: RelayDatabase,
  environmentId: string,
): Promise<{ accountId: string; publicKey: string } | undefined> {
  const state = await findEnvironmentLinkState(db, environmentId);
  if (!state || state.unlinking) return;
  return { accountId: state.accountId, publicKey: state.publicKey };
}

export async function findEnvironmentLinkState(
  db: RelayDatabase,
  environmentId: string,
): Promise<
  | {
      accountId: string;
      name: string | null;
      publicKey: string;
      generation: string;
      unlinking: boolean;
    }
  | undefined
> {
  const [row] = await db
    .select({
      accountId: environmentLinks.accountId,
      name: environmentLinks.name,
      publicKey: environmentLinks.publicKey,
      generation: linkGeneration,
      unlinking: environmentLinks.unlinking,
    })
    .from(environmentLinks)
    .where(eq(environmentLinks.environmentId, environmentId))
    .limit(1);
  return row;
}

/** Block admissions, close every linked generation, then release the links and their dependent rows. */
export async function unlinkAccountEnvironments(
  db: RelayDatabase,
  accountId: string,
  relay: {
    fenceLink(environmentId: string, generation: string): Promise<void>;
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

/** A delayed completion can only delete the generation that Relay acknowledged. */
export async function finishEnvironmentUnlink(
  db: RelayDatabase,
  accountId: string,
  environmentId: string,
  generation: string,
): Promise<void> {
  await db
    .delete(environmentLinks)
    .where(
      and(
        eq(environmentLinks.accountId, accountId),
        eq(environmentLinks.environmentId, environmentId),
        eq(linkGeneration, generation),
        eq(environmentLinks.unlinking, true),
      ),
    );
}

/** Whether this Account can still use the link to authorize access. */
export async function isEnvironmentLinked(
  db: RelayDatabase,
  environmentId: string,
  accountId: string,
): Promise<boolean> {
  const rows = await db
    .select({ environmentId: environmentLinks.environmentId })
    .from(environmentLinks)
    .where(
      and(
        eq(environmentLinks.environmentId, environmentId),
        eq(environmentLinks.accountId, accountId),
        eq(environmentLinks.unlinking, false),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
