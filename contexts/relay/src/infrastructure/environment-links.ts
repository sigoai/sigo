import { and, count, eq, exists, sql, type SQL } from "drizzle-orm";

import {
  environmentOriginSchema,
  type ChannelKeyCertificate,
  type EnvironmentOrigin,
  type RelayLink,
} from "../contract.ts";
import {
  linkNameColumns,
  MAX_NAME_ROUNDS,
  nameIsFree,
  namesAfterReport,
  readLinkNames,
  type LinkNames,
} from "./environment-names.ts";
import {
  placeTaken,
  releasedLink,
  replacedLink,
  toOriginColumns,
  type PredecessorLink,
  type RelayDatabase,
} from "./environment-places.ts";
import { environmentLinks, linkGeneration } from "./schema.ts";

export const MAX_ENVIRONMENTS = 32;

export type LinkResult =
  | "linked"
  | "other_account"
  | "key_changed"
  | "quota_reached"
  /** Another link has the place of this computer. */
  | "computer_active"
  /** The link to replace was gone before the new one was written. */
  | "predecessor_gone"
  | "unlink_pending"
  | "link_pending"
  | "account_unavailable";

export interface LinkInput {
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

/**
 * Registers an environment-to-account link. Quota check and insert happen in a single statement,
 * combined with the update and read-back in one D1 batch (implicit transaction) so concurrent registrations cannot exceed quota.
 * Re-registering an environment already linked to this account with the same key updates the reported name, the origin, and any newer certificate without consuming new quota.
 * The Account eligibility predicate is also checked in the batch so a previously authenticated request cannot register during deletion.
 * With a `predecessor`, the same batch removes that link, whose quota slot and user-chosen name carry over.
 */
export async function linkEnvironment(
  db: RelayDatabase,
  input: ReplacingLinkInput,
  now: Date = new Date(),
): Promise<LinkResult> {
  const { accountId, environmentId, predecessor } = input;
  for (let round = 0; round < MAX_NAME_ROUNDS; round += 1) {
    const { ownName, current, taken } = await readLinkNames(
      db,
      accountId,
      environmentId,
      predecessor?.environmentId,
    );
    const names = namesAfterReport(current, input.name ?? null, taken);
    const result = await linkWithNames(db, input, ownName, names, now);
    if (result !== "name_taken") return result;
  }
  throw new Error("Could not settle on a name for the computer.");
}

type ReplacingLinkInput = LinkInput & { predecessor?: PredecessorLink | undefined };

async function linkWithNames(
  db: RelayDatabase,
  input: ReplacingLinkInput,
  ownName: string | null,
  names: LinkNames,
  now: Date,
): Promise<LinkResult | "name_taken"> {
  const { accountId, environmentId, origin, predecessor, publishLink } = input;
  const accountCanLink = input.accountCanLink ?? sql<boolean>`true`;
  const nameFree = nameIsFree(db, accountId, environmentId, names.name, predecessor?.environmentId);
  const allowed = and(accountCanLink, nameFree);
  const [, , , [link], [state]] = await db.batch([
    updateOwnLink(db, input, ownName, names, allowed),
    insertNewLink(db, input, names, allowed, now),
    db.delete(environmentLinks).where(replacedLink(input, predecessor)),
    db
      .select({
        accountId: environmentLinks.accountId,
        publicKey: environmentLinks.publicKey,
        generation: linkGeneration,
        unlinking: environmentLinks.unlinking,
      })
      .from(environmentLinks)
      .where(eq(environmentLinks.environmentId, environmentId)),
    // D1 returns columns by name, so each expression needs its own.
    db
      .select({
        allowed: sql<number>`${accountCanLink}`.as("allowed"),
        nameFree: sql<number>`${nameFree}`.as("name_free"),
        held: sql<number>`${placeTaken(input, origin)}`.as("held"),
      })
      .from(sql`(select 1)`),
  ]);
  if (!state?.allowed) return "account_unavailable";
  if (!state.nameFree) return "name_taken";
  if (!link) {
    if (state.held) return "computer_active";
    return predecessor ? "predecessor_gone" : "quota_reached";
  }
  // An environment belongs to only one account and cannot be re-linked with a different key.
  if (link.accountId !== accountId) return "other_account";
  if (link.publicKey !== input.publicKey) return "key_changed";
  if (link.unlinking) return "unlink_pending";
  if (!publishLink) return "linked";
  try {
    return (await publishLink(link)) ? "linked" : "unlink_pending";
  } catch {
    return "link_pending";
  }
}

/** Writes what the daemon reports to a link that this Account already has with the same key. */
function updateOwnLink(
  db: RelayDatabase,
  input: ReplacingLinkInput,
  ownName: string | null,
  names: LinkNames,
  allowed: SQL | undefined,
) {
  const { origin, channelKeyCertificate } = input;
  return db
    .update(environmentLinks)
    .set({
      ...linkNameColumns(ownName, names),
      ...toOriginColumns(origin),
      originConflict: placeTaken(input, origin),
      ...(channelKeyCertificate && {
        channelKeyCertificate: sql`case when ${newerCertificate(channelKeyCertificate)}
          then ${JSON.stringify(channelKeyCertificate)}
          else ${environmentLinks.channelKeyCertificate} end`,
      }),
    })
    .where(
      and(
        eq(environmentLinks.environmentId, input.environmentId),
        eq(environmentLinks.accountId, input.accountId),
        eq(environmentLinks.publicKey, input.publicKey),
        eq(environmentLinks.unlinking, false),
        allowed,
      ),
    );
}

/** Adds the link when the Account has a slot for it: a free one, or the one of its predecessor. */
function insertNewLink(
  db: RelayDatabase,
  input: ReplacingLinkInput,
  names: LinkNames,
  allowed: SQL | undefined,
  now: Date,
) {
  const { accountId, channelKeyCertificate, predecessor, quota = MAX_ENVIRONMENTS } = input;
  const { originKind, hostKey, originLabel } = toOriginColumns(input.origin);
  const releasedRow = db
    .select({ environmentId: environmentLinks.environmentId })
    .from(environmentLinks)
    .where(predecessor && releasedLink(accountId, predecessor));
  const used = db
    .select({ value: count() })
    .from(environmentLinks)
    .where(eq(environmentLinks.accountId, accountId));
  const certificate = channelKeyCertificate ? JSON.stringify(channelKeyCertificate) : null;
  return (
    db
      .insert(environmentLinks)
      .select(
        db
          .select({
            environmentId: sql`${input.environmentId}`.as("environment_id"),
            accountId: sql`${accountId}`.as("account_id"),
            publicKey: sql`${input.publicKey}`.as("public_key"),
            name: sql`${names.name}`.as("name"),
            defaultName: sql`${names.defaultName}`.as("default_name"),
            userName: sql`${names.userName}`.as("user_name"),
            linkedAt: sql`${now.getTime()}`.as("linked_at"),
            generation: sql`${crypto.randomUUID()}`.as("generation"),
            unlinking: sql`false`.as("unlinking"),
            channelKeyCertificate: sql`${certificate}`.as("channel_key_certificate"),
            originKind: sql`${originKind}`.as("origin_kind"),
            hostKey: sql`${hostKey}`.as("host_key"),
            originLabel: sql`${originLabel}`.as("origin_label"),
            originConflict: sql`false`.as("origin_conflict"),
          })
          .from(sql`(select 1)`)
          .where(and(predecessor ? exists(releasedRow) : sql`(${used}) < ${quota}`, allowed)),
      )
      // Also when another link has the place of this computer, which the unique indexes check.
      .onConflictDoNothing()
  );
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

/**
 * Record the origin of an active, still-current link, and remove its `predecessor` in the same batch. The name that the
 * user gave the predecessor carries over to a link that shows its default name.
 * Beside another link with that place, this one is marked as a conflict. Returns false when that generation is gone or unlinking.
 */
export async function recordEnvironmentOrigin(
  db: RelayDatabase,
  link: { accountId: string; environmentId: string; generation: string },
  origin: EnvironmentOrigin,
  predecessor?: PredecessorLink,
): Promise<boolean> {
  const current = and(
    eq(environmentLinks.environmentId, link.environmentId),
    eq(environmentLinks.accountId, link.accountId),
    eq(linkGeneration, link.generation),
    eq(environmentLinks.unlinking, false),
  );
  const { accountId, environmentId } = link;
  const { ownName, current: names } = predecessor
    ? await readLinkNames(db, accountId, environmentId, predecessor.environmentId)
    : {};
  const [updated] = await db.batch([
    db
      .update(environmentLinks)
      .set({
        // No other computer can take the name before this batch: the predecessor still shows it.
        ...(names && linkNameColumns(ownName ?? null, names)),
        ...toOriginColumns(origin),
        originConflict: placeTaken(link, origin),
      })
      .where(current)
      .returning({ environmentId: environmentLinks.environmentId }),
    db.delete(environmentLinks).where(replacedLink(link, predecessor)),
  ]);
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
  /** Another link has the place of `origin`. Both computers run, so the user has to choose one. */
  originConflict: boolean;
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
      originConflict: environmentLinks.originConflict,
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
