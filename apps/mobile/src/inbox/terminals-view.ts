import {
  arrangeInbox,
  partitionSnoozed,
  type InboxEntry,
  type InboxGroup,
  type InboxRow,
  type InboxSection,
} from "@sigo/terminals/contract";

import type { ComputerInbox } from "./account-inbox-feed.ts";
import { elapsedSpan } from "./inbox-view.ts";

// The first page of the iPhone (board PhoneTerminals, decision 0234): every agent on every computer in one list, by what
// it waits for. An agent whose computer cannot be reached stays in the group of its last known state.

/** The words of the desktop. `STATUS_LABEL` says "In progress", which the other screens still show. */
export const GROUP_WORDS: Readonly<Record<InboxGroup, string>> = {
  attention: "Needs you",
  done: "Done",
  active: "Working",
  idle: "Idle",
};

/** The Space that shows a terminal. `index` is its place on its computer, which decides its mark. */
export interface TerminalSpace {
  readonly key: string;
  readonly name: string;
  readonly index: number;
  readonly environmentId: string;
}

export type SpaceOf = (entry: InboxEntry) => TerminalSpace | undefined;

/** `away`: known to be out of reach. `connecting`: what is shown may be old, and nothing moves. */
export type Reach = "live" | "connecting" | "away";

export function reachOf({ computer, connected, failure }: ComputerInbox): Reach {
  if (connected && computer.online) return "live";
  return !computer.online || failure ? "away" : "connecting";
}

export interface TerminalsView {
  /** Only groups that have a row. */
  readonly sections: readonly InboxSection[];
  /** Put off by the person until later. */
  readonly later: readonly InboxRow[];
}

/** `chosen` is the key of the one Space to show. A helper is where its agent is. */
export function terminalsView(
  inboxes: readonly ComputerInbox[],
  spaceOf: SpaceOf,
  chosen: string | undefined,
): TerminalsView {
  const { entries, snoozed } = partitionSnoozed(
    inboxes.flatMap(({ inbox, refused }) => (refused ? [] : (inbox?.entries ?? []))),
  );
  const shown = ({ entry }: InboxRow) => chosen === undefined || spaceOf(entry)?.key === chosen;
  return {
    sections: arrangeInbox(entries)
      .map(({ group, rows }) => ({ group, rows: rows.filter(shown) }))
      .filter(({ rows }) => rows.length > 0),
    later: snoozed.map((entry) => ({ entry, helpers: [] })).filter(shown),
  };
}

/** Whose words a row shows and whose page it opens: a helper that waits speaks for its agent. */
export function rowSpeaker({ entry, helpers }: InboxRow): InboxEntry {
  if (entry.group === "attention") return entry;
  return helpers.find(({ group }) => group === "attention") ?? entry;
}

/** The Spaces that have a row, in the order of the computers and of their tabs. */
export function shownSpaces(
  inboxes: readonly ComputerInbox[],
  view: TerminalsView,
  spaceOf: SpaceOf,
): TerminalSpace[] {
  const rows = [...view.sections.flatMap((section) => section.rows), ...view.later];
  const spaces = new Map(
    rows.flatMap(({ entry }) => {
      const space = spaceOf(entry);
      return space ? [[space.key, space] as const] : [];
    }),
  );
  return inboxes.flatMap(({ computer }) =>
    [...spaces.values()]
      .filter(({ environmentId }) => environmentId === computer.id)
      .toSorted((a, b) => a.index - b.index),
  );
}

const UNITS = { minutes: "minute", hours: "hour", days: "day" } as const;

/** What the page says while the phone itself has no connection; `at` is when it last had one. */
export function noConnectionNote(at: number | null, now: number): string {
  const span = elapsedSpan(at, now);
  if (!span || span.kind === "just-now") return "No connection.";
  const unit = UNITS[span.kind];
  return `No connection. This is from ${span.count} ${span.count === 1 ? unit : `${unit}s`} ago.`;
}
