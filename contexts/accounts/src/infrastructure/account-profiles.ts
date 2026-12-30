import { inArray, sql } from "drizzle-orm";

import type { AccountsDatabase } from "./auth.ts";
import { accounts } from "./schema.ts";

// Public profile of Accounts for other contexts that show people (Workspace member lists): name and email only.

export interface AccountProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

export function publicEmail(email: string): string {
  return email.toLowerCase().endsWith("@lark-sub.invalid") ? "" : email;
}

/** D1 binds at most 100 parameters per statement; stay well under it. */
const CHUNK = 90;

/** Profiles of the given Accounts that exist; unknown ids are left out. */
export async function readAccountProfiles(
  db: AccountsDatabase,
  accountIds: readonly string[],
): Promise<AccountProfile[]> {
  const unique = [...new Set(accountIds)];
  const chunks = Array.from({ length: Math.ceil(unique.length / CHUNK) }, (_, index) =>
    unique.slice(index * CHUNK, (index + 1) * CHUNK),
  );
  const rows = await Promise.all(
    chunks.map((ids) =>
      db
        .select({
          id: accounts.id,
          name: accounts.name,
          email: accounts.email,
          emailVerified: accounts.emailVerified,
        })
        .from(accounts)
        .where(inArray(accounts.id, ids)),
    ),
  );
  return rows
    .flat()
    .map((profile) =>
      publicEmail(profile.email)
        ? profile
        : { id: profile.id, name: profile.name, email: "", emailVerified: false },
    );
}

/** Profiles of Accounts matching any of the given emails (case-insensitive); unmatched emails are left out. */
export async function readAccountProfilesByEmails(
  db: AccountsDatabase,
  emails: readonly string[],
): Promise<AccountProfile[]> {
  const unique = [
    ...new Set(
      emails.map((email) => email.trim().toLowerCase()).filter((email) => publicEmail(email)),
    ),
  ];
  if (unique.length === 0) return [];
  const chunks = Array.from({ length: Math.ceil(unique.length / CHUNK) }, (_, index) =>
    unique.slice(index * CHUNK, (index + 1) * CHUNK),
  );
  const rows = await Promise.all(
    chunks.map((batch) =>
      db
        .select({
          id: accounts.id,
          name: accounts.name,
          email: accounts.email,
          emailVerified: accounts.emailVerified,
        })
        .from(accounts)
        .where(inArray(sql`lower(${accounts.email})`, batch)),
    ),
  );
  return rows.flat();
}
