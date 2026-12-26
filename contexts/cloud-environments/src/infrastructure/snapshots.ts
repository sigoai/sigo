import { and, eq, gte, notExists, sql, type SQL } from "drizzle-orm";

import { sha256Hex } from "../domain/sealed-box.ts";
import type { CloudEnvironmentsDatabase } from "./cloud-runtime-ledger.ts";
import {
  accountBotPresenceSnapshots,
  accountBotReadSnapshots,
  botPresenceSnapshots,
  botReadSnapshots,
} from "./schema.ts";

export interface StoredPresenceSnapshot {
  environmentId: string;
  accountId: string;
  snapshotSeq: number;
  keyId: string | null;
  ciphertext: string;
  updatedAt: number;
  /** SHA-256 of the token that reading requires. `null` while only an earlier daemon has uploaded. */
  readTokenHash: string | null;
}

export interface StoredReadSnapshotMeta {
  environmentId: string;
  accountId: string;
  botId: string;
  snapshotSeq: number;
  r2Key: string;
  contentHash: string;
  byteLength: number;
  updatedAt: number;
}

function readSnapshotPrefix(accountId: string, environmentId: string, botId: string): string {
  return `account-read-snapshots/${accountId}/${environmentId}/${botId}/`;
}

export function readSnapshotR2Key(
  accountId: string,
  environmentId: string,
  botId: string,
  snapshotSeq: number,
): string {
  return `${readSnapshotPrefix(accountId, environmentId, botId)}seq-${snapshotSeq}-${crypto.randomUUID()}.enc`;
}

export function readArchivePageR2Key(
  accountId: string,
  environmentId: string,
  botId: string,
  pageId: string,
): string {
  return `${readSnapshotPrefix(accountId, environmentId, botId)}archive/${pageId}.enc`;
}

export function migrationStageR2Key(accountId: string, migrationId: string): string {
  return `migrations/${accountId}/${migrationId}.enc`;
}

export function botMigrationSnapshotR2Key(
  accountId: string,
  environmentId: string,
  botId: string,
): string {
  return `account-migration-snapshots/${accountId}/${environmentId}/${botId}.enc`;
}

/** Publish only while the authorized link remains active, with monotonically increasing sequence per Account. */
export async function putBotPresenceSnapshot(
  db: CloudEnvironmentsDatabase,
  input: StoredPresenceSnapshot,
  activeLink: SQL<boolean>,
): Promise<StoredPresenceSnapshot | undefined> {
  const { environmentId, accountId, snapshotSeq, keyId, ciphertext, updatedAt, readTokenHash } =
    input;
  const table = accountBotPresenceSnapshots;
  const legacy = db
    .select({ sequence: botPresenceSnapshots.snapshotSeq })
    .from(botPresenceSnapshots)
    .where(
      and(
        eq(botPresenceSnapshots.accountId, accountId),
        eq(botPresenceSnapshots.environmentId, environmentId),
        gte(botPresenceSnapshots.snapshotSeq, snapshotSeq),
      ),
    );
  const [row] = await db
    .insert(table)
    .select(
      db
        .select({
          environmentId: sql`${environmentId}`.as("environment_id"),
          accountId: sql`${accountId}`.as("account_id"),
          snapshotSeq: sql`${snapshotSeq}`.as("snapshot_seq"),
          keyId: sql`${keyId}`.as("key_id"),
          ciphertext: sql`${ciphertext}`.as("ciphertext"),
          updatedAt: sql`${updatedAt}`.as("updated_at"),
          readTokenHash: sql`${readTokenHash}`.as("read_token_hash"),
        })
        .from(sql`(select 1)`)
        .where(and(activeLink, notExists(legacy))),
    )
    .onConflictDoUpdate({
      target: [table.accountId, table.environmentId],
      set: {
        snapshotSeq,
        keyId,
        ciphertext,
        updatedAt: new Date(updatedAt),
        // An earlier daemon sends no hash, but the one of the same key still holds.
        readTokenHash: sql`case when excluded.key_id is ${table.keyId}
          then coalesce(excluded.read_token_hash, ${table.readTokenHash})
          else excluded.read_token_hash end`,
      },
      setWhere: sql`excluded.snapshot_seq > ${table.snapshotSeq}`,
    })
    .returning();
  return row && { ...row, updatedAt: row.updatedAt.getTime() };
}

export async function getBotPresenceSnapshot(
  db: CloudEnvironmentsDatabase,
  accountId: string,
  environmentId: string,
): Promise<StoredPresenceSnapshot | undefined> {
  const scoped = accountBotPresenceSnapshots;
  const legacy = botPresenceSnapshots;
  const [[current], [previous]] = await db.batch([
    db
      .select()
      .from(scoped)
      .where(and(eq(scoped.accountId, accountId), eq(scoped.environmentId, environmentId)))
      .limit(1),
    db
      .select()
      .from(legacy)
      .where(and(eq(legacy.accountId, accountId), eq(legacy.environmentId, environmentId)))
      .limit(1),
  ]);
  const row = newest(current, previous);
  return (
    row && {
      ...row,
      updatedAt: row.updatedAt.getTime(),
      readTokenHash: current?.readTokenHash ?? null,
    }
  );
}

/**
 * Whether `readToken` proves that a device holds the current snapshot key of the Environment, which
 * its Host daemon hands to Trusted devices only. An Account session alone does not. True while only
 * a daemon that names no token has uploaded.
 */
export async function mayReadSnapshots(
  snapshot: Pick<StoredPresenceSnapshot, "readTokenHash"> | undefined,
  readToken: string | null,
): Promise<boolean> {
  if (!snapshot?.readTokenHash) return true;
  return readToken !== null && (await sha256Hex(readToken)) === snapshot.readTokenHash;
}

/** Returns the superseded scoped object so the caller can remove it after committing the metadata. */
export async function putBotReadSnapshotMeta(
  db: CloudEnvironmentsDatabase,
  input: StoredReadSnapshotMeta,
  activeLink: SQL<boolean>,
): Promise<{ snapshot: StoredReadSnapshotMeta; supersededR2Key?: string } | undefined> {
  const {
    accountId,
    environmentId,
    botId,
    snapshotSeq,
    r2Key,
    contentHash,
    byteLength,
    updatedAt,
  } = input;
  const [existing] = await scopedReadSnapshot(db, accountId, environmentId, botId);
  const table = accountBotReadSnapshots;
  const legacy = db
    .select({ sequence: botReadSnapshots.snapshotSeq })
    .from(botReadSnapshots)
    .where(
      and(
        eq(botReadSnapshots.accountId, accountId),
        eq(botReadSnapshots.environmentId, environmentId),
        eq(botReadSnapshots.botId, botId),
        gte(botReadSnapshots.snapshotSeq, snapshotSeq),
      ),
    );
  const insert = db.insert(table).select(
    db
      .select({
        environmentId: sql`${environmentId}`.as("environment_id"),
        accountId: sql`${accountId}`.as("account_id"),
        botId: sql`${botId}`.as("bot_id"),
        snapshotSeq: sql`${snapshotSeq}`.as("snapshot_seq"),
        r2Key: sql`${r2Key}`.as("r2_key"),
        contentHash: sql`${contentHash}`.as("content_hash"),
        byteLength: sql`${byteLength}`.as("byte_length"),
        updatedAt: sql`${updatedAt}`.as("updated_at"),
      })
      .from(sql`(select 1)`)
      .where(and(activeLink, notExists(legacy))),
  );
  const [row] = await (
    existing
      ? insert.onConflictDoUpdate({
          target: [table.accountId, table.environmentId, table.botId],
          set: { snapshotSeq, r2Key, contentHash, byteLength, updatedAt: new Date(updatedAt) },
          setWhere: sql`${table.snapshotSeq} = ${existing.snapshotSeq}
            AND excluded.snapshot_seq > ${table.snapshotSeq}`,
        })
      : insert.onConflictDoNothing()
  ).returning();
  if (!row) return;
  const supersededR2Key = existing?.r2Key;
  return {
    snapshot: { ...row, updatedAt: row.updatedAt.getTime() },
    ...(supersededR2Key?.startsWith(readSnapshotPrefix(accountId, environmentId, botId)) &&
      supersededR2Key !== r2Key && { supersededR2Key }),
  };
}

export async function getBotReadSnapshotMeta(
  db: CloudEnvironmentsDatabase,
  accountId: string,
  environmentId: string,
  botId: string,
): Promise<StoredReadSnapshotMeta | undefined> {
  const legacy = botReadSnapshots;
  const [[current], [previous]] = await db.batch([
    scopedReadSnapshot(db, accountId, environmentId, botId),
    db
      .select()
      .from(legacy)
      .where(
        and(
          eq(legacy.accountId, accountId),
          eq(legacy.environmentId, environmentId),
          eq(legacy.botId, botId),
        ),
      )
      .limit(1),
  ]);
  const row = newest(current, previous);
  if (!row) return;
  const { r2Key, snapshotSeq, contentHash, byteLength, updatedAt } = row;
  return {
    accountId,
    environmentId,
    botId,
    r2Key,
    snapshotSeq,
    contentHash,
    byteLength,
    updatedAt: updatedAt.getTime(),
  };
}

function scopedReadSnapshot(
  db: CloudEnvironmentsDatabase,
  accountId: string,
  environmentId: string,
  botId: string,
) {
  const table = accountBotReadSnapshots;
  return db
    .select()
    .from(table)
    .where(
      and(
        eq(table.accountId, accountId),
        eq(table.environmentId, environmentId),
        eq(table.botId, botId),
      ),
    )
    .limit(1);
}

function newest<T extends { snapshotSeq: number }>(
  current: T | undefined,
  previous: T | undefined,
): T | undefined {
  return previous && (!current || previous.snapshotSeq > current.snapshotSeq) ? previous : current;
}
