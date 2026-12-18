import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  inboxEntryIdentity,
  type InboxEntry,
  type InboxEntryIdentity,
  type InboxMark,
  type InboxMarkAction,
  type InboxRequest,
  type InboxResolution,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { z } from "zod";

/** Origin of a projection update: distinguishes historical snapshot recovery (initial/reconnect/missed) from confirmed incremental events. */
export type InboxProjectionOrigin = "snapshot" | "event" | "missed";

/** Agent projection: current snapshot and change notifications (provided by terminals' AgentProjection). */
export interface InboxSource {
  current():
    | {
        inbox: TerminalInbox;
        origin?: InboxProjectionOrigin;
        resolve(target: InboxRequest | TerminalReference): InboxResolution;
      }
    | undefined;
  subscribe(listener: () => void): () => void;
}

/** "Remind in 1 hour". */
export const SNOOZE_MS: number = 60 * 60 * 1000;

const rowSchema = z.object({
  coreId: z.string(),
  address: z.string(),
  kind: z.enum(["read", "snooze", "mute"]),
  createdAt: z.number().int().nullable(),
  turn: z.number().int().nullable(),
  state: z.string().nullable(),
  since: z.number().int().nullable(),
  until: z.number().int().nullable(),
  fired: z.number().int(),
});
type MarkRow = z.infer<typeof rowSchema>;

function terminalKey(coreId: string, terminalId: string) {
  return JSON.stringify([coreId, terminalId]);
}

/** Whether the mark row's recorded identity matches the entry's current identity (used for read and snooze). */
function sameIdentity(row: MarkRow, entry: InboxEntryIdentity) {
  return (
    row.createdAt === entry.createdAt &&
    row.turn === entry.turn &&
    row.state === entry.state &&
    row.since === entry.since
  );
}

export interface InboxMarksOptions {
  /** Snooze duration in milliseconds; defaults to 1 hour. */
  snoozeMs?: number;
  now?: () => number;
  /** Reports SQLite failures from the background `run` loop before it waits for the next change. */
  onError?: (error: unknown) => void;
}

/**
 * Environment-side Inbox marks (read, snooze, mute), stored in `inbox_marks` inside `inbox.sqlite` owned by `sigo-inbox`.
 * At most one row per (terminal, mark kind); new marks overwrite prior ones. Host daemon is the sole writer (ADR-0014),
 * so both the local workbench and trusted devices read/write through it and see the same marks; writes notify subscribers directly without external process discovery.
 */
export class InboxMarks {
  readonly #db: DatabaseSync;
  readonly #environmentId: string;
  readonly #snoozeMs: number;
  readonly #now: () => number;
  readonly #onError: (error: unknown) => void;
  readonly #listeners = new Set<() => void>();
  #rows: MarkRow[] | undefined;
  /** Aborted by `close()`: wakes and ends a running `run` loop. */
  readonly #closing = new AbortController();

  constructor(directory: string, environmentId: string, options: InboxMarksOptions = {}) {
    this.#environmentId = environmentId;
    this.#snoozeMs = options.snoozeMs ?? SNOOZE_MS;
    this.#now = options.now ?? Date.now;
    this.#onError = options.onError ?? (() => undefined);
    this.#db = new DatabaseSync(join(directory, "inbox.sqlite"));
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS inbox_marks (
        core_id TEXT NOT NULL, address TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('read', 'snooze', 'mute')),
        created_at INTEGER, turn INTEGER, state TEXT, since INTEGER,
        until INTEGER, fired INTEGER NOT NULL DEFAULT 0, marked_at INTEGER NOT NULL,
        PRIMARY KEY (core_id, address, kind)
      );
    `);
  }

  /** Record a user mark action. Read and snooze track the entry identity, while mute tracks the terminal; snooze due times are computed by the environment without trusting client clocks. */
  mark(action: InboxMarkAction, entry: InboxEntryIdentity): void {
    const { coreId, terminalId } = entry.reference;
    if (action === "unmute") {
      this.#db
        .prepare("DELETE FROM inbox_marks WHERE core_id = ? AND address = ? AND kind = 'mute'")
        .run(coreId, terminalId);
    } else {
      const now = this.#now();
      const identity = action === "mute" ? [entry.createdAt, null, null, null] : identityOf(entry);
      this.#db
        .prepare(
          `INSERT OR REPLACE INTO inbox_marks
             (core_id, address, kind, created_at, turn, state, since, until, fired, marked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(
          coreId,
          terminalId,
          action,
          ...identity,
          action === "snooze" ? now + this.#snoozeMs : null,
          now,
        );
    }
    this.#changed();
  }

  /** Apply stored marks onto projection entries; inspects only rows and entries without checking the clock (due transitions are written back by `settle`). */
  decorate(inbox: TerminalInbox): TerminalInbox {
    const rows = this.#load();
    if (!rows.length) return inbox;
    const byTerminal = new Map<string, MarkRow[]>();
    for (const row of rows) {
      const key = terminalKey(row.coreId, row.address);
      byTerminal.set(key, [...(byTerminal.get(key) ?? []), row]);
    }
    return {
      ...inbox,
      entries: inbox.entries.map((entry) => {
        const marks = byTerminal.get(
          terminalKey(entry.reference.coreId, entry.reference.terminalId),
        );
        return marks ? { ...entry, mark: markOf(entry, marks) } : entry;
      }),
    };
  }

  /** Inbox source decorated with marks: notifies on either projection or mark changes; preserves projection origin while mark changes report `origin: "event"`. */
  marked(source: InboxSource): InboxSource {
    let fromMarks = false;
    return {
      current: () => {
        const projected = source.current();
        if (!projected) return undefined;
        return {
          ...projected,
          ...(fromMarks && { origin: "event" as const }),
          inbox: this.decorate(projected.inbox),
        };
      },
      subscribe: (listener) => {
        const offSource = source.subscribe(() => {
          fromMarks = false;
          listener();
        });
        const offMarks = this.subscribe(() => {
          fromMarks = true;
          try {
            listener();
          } finally {
            fromMarks = false;
          }
        });
        return () => {
          offSource();
          offMarks();
        };
      },
    };
  }

  /** Invoke `listener` after mark changes; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Reconcile marks against the projection: when a snooze is due and its request is still active, return it to unread with `remindedAt`, otherwise drop it;
   * remove all marks (including mute) once a terminal is gone (core connected, terminal unavailable). Leave untouched while the core is disconnected.
   */
  settle(source: InboxSource): void {
    if (this.#closing.signal.aborted) return;
    const projected = source.current();
    if (!projected) return;
    const now = this.#now();
    const entries = new Map(
      projected.inbox.entries.map((entry) => [
        terminalKey(entry.reference.coreId, entry.reference.terminalId),
        entry,
      ]),
    );
    const remove = this.#db.prepare(
      "DELETE FROM inbox_marks WHERE core_id = ? AND address = ? AND kind = ?",
    );
    const fire = this.#db.prepare(
      "UPDATE inbox_marks SET fired = 1 WHERE core_id = ? AND address = ? AND kind = 'snooze'",
    );
    let changed = false;
    for (const row of this.#load()) {
      const entry = entries.get(terminalKey(row.coreId, row.address));
      const gone =
        !entry &&
        projected.resolve({
          environmentId: this.#environmentId,
          coreId: row.coreId,
          terminalId: row.address,
        }).status === "terminal_unavailable";
      if (gone) {
        remove.run(row.coreId, row.address, row.kind);
        changed = true;
        continue;
      }
      if (row.kind !== "snooze" || !entry) continue;
      const current = sameIdentity(row, entry);
      if (row.fired ? !current : row.until !== null && row.until <= now && !current) {
        // When due, the request already changed (handled or new turn), or changed after re-alerting: discard this snooze mark.
        remove.run(row.coreId, row.address, "snooze");
        changed = true;
      } else if (!row.fired && row.until !== null && row.until <= now) {
        fire.run(row.coreId, row.address);
        const read = this.#load().find(
          (other) =>
            other.kind === "read" &&
            terminalKey(other.coreId, other.address) === terminalKey(row.coreId, row.address),
        );
        if (read && sameIdentity(read, entry)) remove.run(row.coreId, row.address, "read");
        changed = true;
      }
    }
    if (changed) this.#changed();
  }

  /**
   * Earliest pending snooze due timestamp. Already-overdue rows waiting for a disconnected core are excluded until the projection updates.
   */
  nextDue(): number | undefined {
    const now = this.#now();
    const due = this.#load()
      .filter(({ kind, fired, until }) => kind === "snooze" && !fired && until !== null)
      .map(({ until }) => until ?? 0)
      .filter((until) => until > now);
    return due.length ? Math.min(...due) : undefined;
  }

  /**
   * Reconcile marks whenever the projection or marks change, and wake when the earliest snooze becomes due.
   * Report SQLite failures through `onError` and retry on the next change.
   * Stop reconciling when `shutdown` aborts or the store closes.
   */
  async run(source: InboxSource, shutdown: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([shutdown, this.#closing.signal]);
    let wake = new AbortController();
    const poke = () => wake.abort();
    const offSource = source.subscribe(poke);
    const offMarks = this.subscribe(poke);
    try {
      while (!signal.aborted) {
        wake = new AbortController();
        let due: number | undefined;
        try {
          this.settle(source);
          due = this.nextDue();
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR")) {
            throw error;
          }
          if (signal.aborted) break;
          this.#rows = undefined;
          this.#onError(error);
        }
        await sleep(due === undefined ? undefined : due - this.#now() + 1, signal, wake.signal);
      }
    } finally {
      offSource();
      offMarks();
    }
  }

  /** Close the database; idempotent. A running `run` loop exits on its next wake without further writes. */
  close(): void {
    if (this.#closing.signal.aborted) return;
    this.#closing.abort();
    this.#listeners.clear();
    this.#db.close();
  }

  #load(): MarkRow[] {
    this.#rows ??= this.#db
      .prepare(
        `SELECT core_id AS coreId, address, kind, created_at AS createdAt, turn, state, since,
           until, fired
         FROM inbox_marks`,
      )
      .all()
      .map((row) => rowSchema.parse(row));
    return this.#rows;
  }

  #changed() {
    this.#rows = undefined;
    this.#notify();
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}

function identityOf(entry: InboxEntryIdentity) {
  const { createdAt, turn, state, since } = inboxEntryIdentity(entry);
  return [createdAt, turn, state, since];
}

function markOf(entry: InboxEntry, rows: readonly MarkRow[]): InboxMark {
  const find = (kind: MarkRow["kind"]) => rows.find((row) => row.kind === kind);
  const read = find("read");
  const snooze = find("snooze");
  const mute = find("mute");
  const snoozed = snooze && sameIdentity(snooze, entry) ? snooze : undefined;
  return {
    read: entry.mark.read || (entry.group !== "done" && !!read && sameIdentity(read, entry)),
    snoozedUntil: snoozed && !snoozed.fired ? snoozed.until : null,
    remindedAt: snoozed?.fired ? snoozed.until : null,
    muted: !!mute && mute.createdAt === entry.createdAt,
  };
}

function sleep(ms: number | undefined, signal: AbortSignal, wake: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = ms === undefined ? undefined : setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      wake.removeEventListener("abort", done);
      resolve();
    }
    if (signal.aborted || wake.aborted) return done();
    signal.addEventListener("abort", done, { once: true });
    wake.addEventListener("abort", done, { once: true });
  });
}
