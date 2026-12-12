import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { z } from "zod";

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

interface LinkRow {
  service: string;
  account_id: string;
  linked_at: number;
  unlinked_at?: number | null | undefined;
  account_name?: string | null | undefined;
}

export const linkRowSchema: z.ZodType<LinkRow> = z.object({
  service: z.string(),
  account_id: z.string(),
  linked_at: z.number(),
  unlinked_at: z.number().nullish(),
  account_name: z.string().nullish(),
});

export function accountLink(data: z.infer<typeof linkRowSchema>): AccountLink {
  const accountName = data.account_name?.trim();
  return {
    service: data.service,
    accountId: data.account_id,
    ...(accountName && { accountName }),
    linkedAt: new Date(data.linked_at),
    ...(typeof data.unlinked_at === "number" && { unlinkedAt: new Date(data.unlinked_at) }),
  };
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
