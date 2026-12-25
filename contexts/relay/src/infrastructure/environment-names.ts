import { and, eq, isNotNull, ne, notExists, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { MAX_ENVIRONMENT_NAME } from "../contract.ts";
import type { RelayDatabase } from "./environment-places.ts";
import { environmentLinks, linkGeneration } from "./schema.ts";

/** Another computer can take a name between reading and writing. Every lost round means that one did. */
export const MAX_NAME_ROUNDS = 64;

/**
 * The name of one EnvironmentLink (ADR-0100). `name` is what every client shows, unique in the Account; it is stored
 * with its number, so removing another computer never changes it.
 */
export interface LinkNames {
  name: string | null;
  /** What the daemon reported last. */
  defaultName: string | null;
  /** What the user chose, without a number. While it is set, a reported name never replaces `name`. */
  userName: string | null;
}

/** The name that the user gave a link, or null while it shows its default name. */
function chosenName(names: LinkNames): string | null {
  // A name without a reported one was written before the two were separate. It can be a rename, so it stays.
  return names.userName ?? (names.defaultName === null ? names.name : null);
}

/**
 * The names of a link that takes the place of `replaced`: a name that the user chose carries over, except to a link
 * that has one of its own. A link that is not in the list yet has no names and starts from those of `replaced`.
 */
function namesAfterReplacement(
  own: LinkNames | undefined,
  replaced: LinkNames | undefined,
): LinkNames | undefined {
  if (!own || !replaced) return own ?? replaced;
  const inherited = chosenName(own) === null ? chosenName(replaced) : null;
  if (inherited === null) return own;
  return { name: replaced.name, defaultName: own.defaultName, userName: inherited };
}

/**
 * The names of a link after its daemon reports `reported`. `current` comes from {@link readLinkNames}; `taken` holds the names of the other computers in the Account.
 */
export function namesAfterReport(
  current: LinkNames | undefined,
  reported: string | null,
  taken: readonly string[],
): LinkNames {
  const defaultName = reported ?? current?.defaultName ?? null;
  const userName = current ? chosenName(current) : null;
  const unchanged = userName !== null || defaultName === current?.defaultName;
  // Two links from before names were unique can share one.
  if (unchanged && current?.name != null && !taken.includes(current.name))
    return { name: current.name, defaultName, userName };
  const wanted = userName ?? defaultName;
  return { name: wanted === null ? null : availableName(wanted, taken), defaultName, userName };
}

/** `wanted`, or `wanted` with the first free number when another computer already shows it. */
export function availableName(wanted: string, taken: readonly string[]): string {
  // Two spellings of one accented character look the same.
  const used = new Set(taken.map((name) => name.normalize("NFC")));
  const base = wanted.normalize("NFC");
  if (!used.has(base)) return base;
  for (let number = 2; ; number += 1) {
    const suffix = ` ${number}`;
    const name = truncate(base, MAX_ENVIRONMENT_NAME - suffix.length).trimEnd() + suffix;
    if (!used.has(name)) return name;
  }
}

/** Shorten to `length` code points without splitting what a person sees as one character. */
function truncate(value: string, length: number): string {
  let kept = "";
  let used = 0;
  for (const { segment } of new Intl.Segmenter("und", { granularity: "grapheme" }).segment(value)) {
    used += Array.from(segment).length;
    if (used > length) break;
    kept += segment;
  }
  return kept;
}

/**
 * The names that a link has so far, including what it takes over from a link that is `replaced`, and the names of the
 * other computers in its Account. `ownName` is what the row itself shows, for {@link linkNameColumns}.
 */
export async function readLinkNames(
  db: RelayDatabase,
  accountId: string,
  environmentId: string,
  replaced?: string,
): Promise<{ ownName: string | null; current: LinkNames | undefined; taken: string[] }> {
  const rows = await db
    .select({
      environmentId: environmentLinks.environmentId,
      name: environmentLinks.name,
      defaultName: environmentLinks.defaultName,
      userName: environmentLinks.userName,
    })
    .from(environmentLinks)
    .where(eq(environmentLinks.accountId, accountId));
  const own = rows.find((row) => row.environmentId === environmentId);
  return {
    ownName: own?.name ?? null,
    current: namesAfterReplacement(
      own,
      rows.find((row) => row.environmentId === replaced),
    ),
    taken: rows.flatMap((row) =>
      row.environmentId === environmentId || row.environmentId === replaced || row.name === null
        ? []
        : [row.name],
    ),
  };
}

/** Writes `names` to an existing row, unless the user renamed it after `ownName` was read. */
export function linkNameColumns(
  ownName: string | null,
  names: LinkNames,
): { name: SQL; defaultName: string | null; userName: SQL } {
  return {
    name: sql`case when ${environmentLinks.name} is ${ownName} then ${names.name} else ${environmentLinks.name} end`,
    defaultName: names.defaultName,
    userName: sql`coalesce(${environmentLinks.userName}, ${names.userName})`,
  };
}

/** Whether no other computer in the Account, except a `replaced` one, shows `name`. Checked in the statement that writes it. */
export function nameIsFree(
  db: RelayDatabase,
  accountId: string,
  environmentId: string,
  name: string | null,
  replaced?: string,
): SQL {
  if (name === null) return sql`true`;
  const other = alias(environmentLinks, "other_link");
  return notExists(
    db
      .select({ one: sql`1` })
      .from(other)
      .where(
        and(
          eq(other.accountId, accountId),
          ne(other.environmentId, environmentId),
          replaced === undefined ? undefined : ne(other.environmentId, replaced),
          isNotNull(other.name),
          eq(other.name, name),
        ),
      ),
  );
}

/**
 * Set the name that the user chose, only on the active link generation that the Account selected. Another computer that
 * shows it already keeps it, and this one gets a number. Returns false when that generation is gone or unlinking.
 */
export async function renameEnvironment(
  db: RelayDatabase,
  accountId: string,
  environmentId: string,
  generation: string,
  userName: string,
): Promise<boolean> {
  for (let round = 0; round < MAX_NAME_ROUNDS; round += 1) {
    const { taken } = await readLinkNames(db, accountId, environmentId);
    const name = availableName(userName, taken);
    const nameFree = nameIsFree(db, accountId, environmentId, name);
    const [updated, [check]] = await db.batch([
      db
        .update(environmentLinks)
        .set({ name, userName })
        .where(
          and(
            eq(environmentLinks.accountId, accountId),
            eq(environmentLinks.environmentId, environmentId),
            eq(linkGeneration, generation),
            eq(environmentLinks.unlinking, false),
            nameFree,
          ),
        )
        .returning({ environmentId: environmentLinks.environmentId }),
      db.select({ nameFree: sql<number>`${nameFree}` }).from(sql`(select 1)`),
    ]);
    if (updated.length > 0) return true;
    if (check?.nameFree) return false;
  }
  throw new Error("Could not settle on a name for the computer.");
}

/** What clients show for a link: its name, or the start of its ID when it never had one. */
export function shownName(link: { environmentId: string; name: string | null }): string {
  return link.name ?? link.environmentId.slice(0, 8);
}
