import type { CoreMachine } from "@sigo/environment/contract";
import type { CoreRawTerminal, CoreSession } from "@sigo/environment/server";

import { coreTerminalSchema, type CoreTerminal, type CoreTerminals } from "./core-inbox.ts";

export const RETRY_MIN_MS: number = 250;
export const RETRY_MAX_MS: number = 5000;

/** These events do not affect Inbox fields and do not need a follow-up read. */
export const IGNORED_EVENTS: ReadonlySet<string> = new Set(["doc", "size"]);

/** These delta events already carry up-to-date fields from the shared projection and need no extra terminal.get. */
export const DIRECT_DELTA_EVENTS: ReadonlySet<string> = new Set([
  "title",
  "labels",
  "foreground",
  "finished",
  "exited",
  "restarted",
  "supplement",
]);

export function wait(
  ms: number | undefined,
  signal: AbortSignal,
  wake?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    const signals = wake ? [signal, wake] : [signal];
    // Already woken before waiting began (e.g. refresh called while resolving socket): an already-aborted signal will not fire again.
    if (signals.some(({ aborted }) => aborted)) return resolve();
    const timer = ms === undefined ? undefined : setTimeout(done, ms);
    function done() {
      if (timer !== undefined) clearTimeout(timer);
      for (const each of signals) each.removeEventListener("abort", done);
      resolve();
    }
    for (const each of signals) each.addEventListener("abort", done, { once: true });
  });
}

export interface FollowedCore extends Omit<CoreTerminals, "terminals"> {
  terminals: Map<string, CoreTerminal>;
}

export interface SharedHostCore {
  localCoreId: string;
  localCoreName: string | null;
  generation: number;
  seq: number;
  terminals: Map<string, { terminal: CoreTerminal; seq: number }>;
  deletedSeq: Map<string, number>;
  machines: CoreMachine[];
  dirty: Map<string, { generation: number; seq: number }>;
  refreshing: boolean;
  refreshController: AbortController;
}

export interface PlacementWatcher {
  controller: AbortController;
  placed: ReadonlySet<string>;
}

export type WatchPlacements = (
  session: CoreSession,
  signal: AbortSignal,
) => AsyncIterable<ReadonlySet<string>>;

export function targetKey(session: {
  coreId: string;
  machine?: { sourceCoreId: string; name: string; state: string } | undefined;
}): string {
  return [
    session.coreId,
    session.machine?.sourceCoreId ?? "",
    session.machine?.name ?? "",
    session.machine?.state ?? "",
  ].join("\u0000");
}

export function inboxItemKey(coreId: string, address: string): string {
  return `${coreId}\u0000${address}`;
}

export function parseRawTerminal(raw: CoreRawTerminal): CoreTerminal | undefined {
  const parsed = coreTerminalSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Merge delta/backfilled terminal facts: preserve richer backfilled agent status fields while merging the latest directory, label, and foreground fields. */
export function mergeTerminalFacts(
  existing: CoreTerminal | undefined,
  incoming: CoreTerminal,
): CoreTerminal {
  if (!existing) return incoming;
  const keepAgent = existing.reported && !incoming.reported;
  return {
    ...incoming,
    ...(keepAgent && {
      reported: existing.reported,
      status: existing.status,
      status_ms: existing.status_ms,
      turn: existing.turn,
      created_ms: existing.created_ms,
      parent: existing.parent,
    }),
    ...(incoming.labels === undefined && existing.labels !== undefined
      ? { labels: existing.labels }
      : {}),
  };
}
