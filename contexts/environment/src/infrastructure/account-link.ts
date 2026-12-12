import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import {
  ENVIRONMENT_LINK_STATUS_PATH,
  environmentLinkStatusSchema,
  readEnvironmentLinkETag,
  type EnvironmentLinkStatusRequest,
} from "@sigo/relay/contract";
import { z } from "zod";

import { loadEnvironmentId } from "./environment-identity.ts";

// Account link stored locally on the Environment (written by `sigo login`). When the Account is deleted or unlinked,
// the cloud removes the EnvironmentLink; once the Environment observes this, it records "unlinked" locally.
// Trusted devices remain stored locally on the Environment and are left untouched by the cloud for the user to revoke.

export interface AccountLink {
  /** Sigo Service origin this Environment is linked to. */
  service: string;
  accountId: string;
  /** Display name (or email fallback) of the linked Account, persisted at link time; absent for links saved before SIGO-403. */
  accountName?: string;
  linkedAt: Date;
  /** Timestamp when the Service reported the link removed; omitted while still linked. */
  unlinkedAt?: Date;
}

export type AccountLinkState =
  | { kind: "not_linked" }
  | { kind: "linked"; link: AccountLink }
  | { kind: "unlinked"; link: AccountLink & { unlinkedAt: Date } }
  /** Service is temporarily unreachable or returned an invalid response; status cannot be confirmed. */
  | { kind: "unknown"; link: AccountLink };

function openLinkDatabase(directory: string): DatabaseSync {
  const database = new DatabaseSync(join(directory, "environment.sqlite"));
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS account_link (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      service TEXT NOT NULL, account_id TEXT NOT NULL, linked_at INTEGER NOT NULL,
      unlinked_at INTEGER, account_name TEXT
    );
  `);
  // Tables created in SIGO-37 lack unlinked_at; tables created before SIGO-403 lack account_name.
  const columns = database.prepare("PRAGMA table_info(account_link)").all();
  if (!columns.some((column) => column.name === "unlinked_at"))
    database.exec("ALTER TABLE account_link ADD COLUMN unlinked_at INTEGER");
  if (!columns.some((column) => column.name === "account_name"))
    database.exec("ALTER TABLE account_link ADD COLUMN account_name TEXT");
  return database;
}

const SQLITE_BUSY = 5;
const LINK_LOCK_WAIT_MS = 15_000;
const LINK_LOCK_RETRY_MS = 25;

/** Serialize remote link mutations and their local writes across CLI and Host daemon processes. */
export async function withAccountLinkMutation<T>(
  directory: string,
  signal: AbortSignal | undefined,
  mutate: () => T | Promise<T>,
): Promise<T> {
  // Keep this transaction off environment.sqlite so identity and read paths can keep working.
  const lock = new DatabaseSync(join(directory, "account-link.lock"), { timeout: 0 });
  const deadline = performance.now() + LINK_LOCK_WAIT_MS;
  try {
    for (;;) {
      signal?.throwIfAborted();
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (!(error instanceof Error) || !("errcode" in error) || error.errcode !== SQLITE_BUSY)
          throw error;
        if (performance.now() >= deadline)
          throw new Error("Another account link operation is still running. Try again.", {
            cause: error,
          });
        await delay(LINK_LOCK_RETRY_MS, undefined, { signal });
      }
    }
    return await mutate();
  } finally {
    // Closing rolls back the empty transaction and releases its lock, including on failure.
    lock.close();
  }
}

/** Record the link after a successful `sigo login`; re-logging in clears any prior unlinked state. */
export function saveAccountLink(
  directory: string,
  link: { service: string; accountId: string; accountName?: string },
): void {
  const database = openLinkDatabase(directory);
  const accountName = link.accountName?.trim() || null;
  try {
    // Give each saved link its own CAS snapshot, even when saves share a clock tick.
    database
      .prepare(
        `INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
         VALUES (1, ?, ?, ?, NULL, ?)
         ON CONFLICT (singleton) DO UPDATE SET
           service = excluded.service,
           account_id = excluded.account_id,
           linked_at = max(account_link.linked_at + 1, excluded.linked_at),
           unlinked_at = NULL,
           account_name = excluded.account_name`,
      )
      .run(link.service, link.accountId, Date.now(), accountName);
  } finally {
    database.close();
  }
}

export function markAccountLinkUnlinked(directory: string, link: AccountLink, now: Date): void {
  const database = openLinkDatabase(directory);
  try {
    database
      .prepare(
        "UPDATE account_link SET unlinked_at = ? WHERE singleton = 1 AND service = ? AND account_id = ? AND linked_at = ? AND unlinked_at IS NULL",
      )
      .run(now.getTime(), link.service, link.accountId, link.linkedAt.getTime());
  } finally {
    database.close();
  }
}

const linkRowSchema = z.object({
  service: z.string(),
  account_id: z.string(),
  linked_at: z.number(),
  unlinked_at: z.number().nullish(),
  account_name: z.string().nullish(),
});

function accountLink(data: z.infer<typeof linkRowSchema>): AccountLink {
  const accountName = data.account_name?.trim();
  return {
    service: data.service,
    accountId: data.account_id,
    ...(accountName && { accountName }),
    linkedAt: new Date(data.linked_at),
    ...(typeof data.unlinked_at === "number" && { unlinkedAt: new Date(data.unlinked_at) }),
  };
}

/** Return the Service and Account this Environment is currently linked to; undefined if never linked via `sigo login`. */
export function loadAccountLink(directory: string): AccountLink | undefined {
  loadEnvironmentId(directory);
  const database = openLinkDatabase(directory);
  try {
    const row = database
      .prepare(
        "SELECT service, account_id, linked_at, unlinked_at, account_name FROM account_link WHERE singleton = 1",
      )
      .get();
    const parsed = linkRowSchema.safeParse(row);
    return parsed.success ? accountLink(parsed.data) : undefined;
  } finally {
    database.close();
  }
}

/** Read the stored link and identity without creating a database, migrating it, or marking the link unlinked. */
export function readAccountLinkSnapshot(
  directory: string,
): { link: AccountLink; environmentId: string | undefined } | undefined {
  const path = join(directory, "environment.sqlite");
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile()) throw new Error("Environment database must be a regular file.");
  using database = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  database.exec("BEGIN");
  const tableExists = database.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
  );
  if (!tableExists.get("account_link")) return;
  const row = database.prepare("SELECT * FROM account_link WHERE singleton = 1").get();
  if (!row) return;
  const link = accountLink(linkRowSchema.parse(row));
  const id = tableExists.get("environment")
    ? database.prepare("SELECT id FROM environment WHERE singleton = 1").get()?.id
    : undefined;
  return { link, environmentId: typeof id === "string" && id.length > 0 ? id : undefined };
}

const TIMEOUT_MS = 10_000;

export async function readAccountLinkStatus(
  link: Pick<AccountLink, "service" | "accountId">,
  environmentId: string,
  signal?: AbortSignal,
  publicKey?: string,
): Promise<
  | { linked: boolean; active?: boolean; keyMatches?: boolean; etag?: string; generation?: string }
  | undefined
> {
  const body: EnvironmentLinkStatusRequest = {
    environmentId,
    accountId: link.accountId,
    includeActive: true,
    ...(publicKey && { publicKey }),
  };
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(new URL(ENVIRONMENT_LINK_STATUS_PATH, link.service), {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return undefined;
    const status = environmentLinkStatusSchema.safeParse(await response.json());
    if (!status.success) return undefined;
    const etag = response.headers.get("ETag");
    const generation = readEnvironmentLinkETag(etag);
    return {
      linked: status.data.linked,
      ...(status.data.active !== undefined && { active: status.data.active }),
      ...(status.data.keyMatches !== undefined && { keyMatches: status.data.keyMatches }),
      ...(etag && generation && { etag, generation }),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    // Network failure, timeout, or non-JSON: cannot confirm, treat as unknown without altering local state.
    return undefined;
  }
}

/**
 * Verify with the linked Service whether this Environment is still linked to the Account. Skips querying if already
 * recorded as unlinked; persists the unlinked state locally when the Service reports it so offline views can still show it.
 */
export async function checkAccountLink(
  directory: string,
  options: { signal?: AbortSignal } = {},
): Promise<AccountLinkState> {
  const link = loadAccountLink(directory);
  if (!link) return { kind: "not_linked" };
  if (link.unlinkedAt) return { kind: "unlinked", link: { ...link, unlinkedAt: link.unlinkedAt } };
  const status = await readAccountLinkStatus(link, loadEnvironmentId(directory), options.signal);
  if (!status) return { kind: "unknown", link };
  if (status.linked) return { kind: "linked", link };
  const unlinkedAt = new Date();
  markAccountLinkUnlinked(directory, link, unlinkedAt);
  return { kind: "unlinked", link: { ...link, unlinkedAt } };
}
