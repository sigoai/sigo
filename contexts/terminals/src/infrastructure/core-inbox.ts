import type { CoreMachineTarget, CoreSessions } from "@sigo/environment/server";
import { z } from "zod";

import {
  BOT_OWNED_TERMINAL_LABEL,
  compareInboxEntries,
  HERDR_SEEN_LABEL,
  inboxGroupOf,
  NO_INBOX_MARK,
  SCRATCH_TERMINAL_LABEL,
  shownTitle,
  type AgentState,
  type InboxEntry,
  type InboxEntryIdentity,
  type InboxRequest,
  type InboxResolution,
  type InboxTerminal,
  type TerminalInbox,
  type TerminalReference,
} from "../contract.ts";
import { referencePart } from "../reference.ts";

/**
 * Single serialization boundary mapping `herdr-core` OSC 7501 `status.state` wire words
 * (`working`, `blocked`, `done`, `idle`, `error`) to canonical Sigo `AgentState` values (ADR-0084).
 */
export function parseCoreAgentState(state: string): AgentState | null {
  switch (state) {
    case "blocked":
      return "needs_you";
    case "working":
      return "in_progress";
    case "done":
      return "done";
    case "idle":
      return "idle";
    case "error":
      return "error";
    default:
      return null;
  }
}

/** Terminal facts on the `herdr-core` wire protocol (shared shape across `terminal.list`, `terminal.get`, and event snapshots). */
export const coreTerminalSchema: z.ZodType<CoreTerminal> = z.object({
  address: referencePart,
  name: z.string().nullable().default(null),
  title: z.string().default(""),
  state: z.enum(["live", "finished"]),
  cwd: z.string().max(4096).optional(),
  reported: z.boolean().default(false),
  labels: z.record(z.string(), z.string()).optional(),
  status: z
    .object({
      state: z.string(),
      app: z.string().optional(),
      kind: z.string().nullish(),
      msg: z.string().optional(),
      title: z.string().optional(),
      progress: z.number().int().nonnegative().nullish(),
    })
    .nullish()
    .transform((status) => status ?? null),
  created_ms: z.number().int().nonnegative().optional(),
  status_ms: z
    .number()
    .int()
    .nonnegative()
    .nullish()
    .transform((value) => value ?? null),
  turn: z.number().int().nonnegative().default(0),
  parent: z
    .string()
    .nullish()
    .transform((value) => value || null),
  foreground: z
    .object({ cwd: z.string().optional() })
    .nullish()
    .transform((value) => value ?? null),
});

export interface CoreTerminal {
  address: string;
  name: string | null;
  title: string;
  state: "live" | "finished";
  /** Directory/fact cwd; live terminals prefer foreground.cwd, finished terminals fall back to this (SIGO-195 review C3). */
  cwd?: string | undefined;
  reported: boolean;
  labels?: Record<string, string> | undefined;
  status: {
    state: string;
    app?: string | undefined;
    kind?: string | null | undefined;
    msg?: string | undefined;
    title?: string | undefined;
    progress?: number | null | undefined;
  } | null;
  created_ms?: number | undefined;
  status_ms: number | null;
  turn: number;
  parent: string | null;
  foreground: { cwd?: string | undefined } | null;
}

/** Current terminal facts for a single core. */
export interface CoreTerminals {
  coreId: string;
  coreName?: string | undefined;
  terminals: Iterable<CoreTerminal>;
  /** Terminals occupying a pane in this shared layout. */
  placed?: ReadonlySet<string>;
  machine?: Pick<CoreMachineTarget, "name" | "host" | "sourceCoreId">;
}

/** Origin of a projection update: distinguishes historical snapshot recovery (initial / reconnect / missed) from confirmed new delta events. */
export type InboxProjectionOrigin = "snapshot" | "event" | "missed";

export interface ProjectedInbox {
  inbox: TerminalInbox;
  /** Origin of the latest projection update; treated as a live event when omitted (simplified unit tests or legacy callers). */
  origin?: InboxProjectionOrigin;
  resolve(target: InboxRequest | TerminalReference): InboxResolution;
}

interface Answerable {
  blocked: boolean;
  createdAt: number | undefined;
  current: InboxRequest | null;
  /** Kept terminal lost its original foreground process and is waiting for core to launch a replacement shell: terminal remains, but no answerable request exists. */
  waiting: boolean;
}

function seenTurnOf(terminal: CoreTerminal): number | null {
  const label = terminal.labels?.[HERDR_SEEN_LABEL];
  if (!label || !/^\d+$/.test(label)) return null;
  const seen = Number(label);
  return Number.isSafeInteger(seen) ? seen : null;
}

const seenWrites = new WeakMap<CoreSessions, Map<string, Promise<void>>>();

/** Verify and write sequentially per terminal so concurrent Sigo requests cannot overwrite a newer turn with an older one. */
export async function markAgentSeen(
  sessions: CoreSessions,
  environmentId: string,
  entry: InboxEntryIdentity,
  active: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  let writes = seenWrites.get(sessions);
  if (!writes) {
    writes = new Map();
    seenWrites.set(sessions, writes);
  }
  const key = JSON.stringify([entry.reference.coreId, entry.reference.terminalId]);
  function mark() {
    signal.throwIfAborted();
    return writeSeen(sessions, environmentId, entry, active, signal);
  }
  const pending = (writes.get(key) ?? Promise.resolve()).then(mark, mark);
  writes.set(key, pending);
  try {
    await pending;
  } finally {
    if (writes.get(key) === pending) writes.delete(key);
  }
}

/** Confirm only completed turns actually seen by a client. Read marks for requests and errors are handled separately by notifications. */
async function writeSeen(
  sessions: CoreSessions,
  environmentId: string,
  entry: InboxEntryIdentity,
  active: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  const { reference, createdAt, turn } = entry;
  if (reference.environmentId !== environmentId) return;
  const core = await sessions.find(reference.coreId, signal);
  const raw = await core?.terminal(reference.terminalId, signal);
  if (!core || raw === undefined || !active()) return;
  const terminal = coreTerminalSchema.parse(raw);
  if (
    terminal.state !== "live" ||
    (terminal.created_ms ?? null) !== createdAt ||
    terminal.turn !== turn ||
    !terminal.status ||
    inboxGroupOf(parseCoreAgentState(terminal.status.state), turn, seenTurnOf(terminal)) !== "done"
  )
    return;
  await core.label(reference.terminalId, { [HERDR_SEEN_LABEL]: String(turn) }, signal);
}

export function inboxEntryTitle(
  terminal: Pick<CoreTerminal, "address" | "name" | "title" | "status">,
): string {
  return (
    (terminal.status?.title ? shownTitle(terminal.status.title) : "") ||
    terminal.name ||
    shownTitle(terminal.title) ||
    terminal.address
  );
}

export function inboxFallbackTitle(
  terminal: Pick<CoreTerminal, "address" | "name" | "title">,
): string {
  return terminal.name || shownTitle(terminal.title) || terminal.address;
}

function entryOf(
  reference: TerminalReference,
  terminal: CoreTerminal,
  parent: TerminalReference | null,
  detached: boolean,
): InboxEntry {
  const { status } = terminal;
  const state = status ? parseCoreAgentState(status.state) : null;
  const { created_ms: createdAt, status_ms: since, turn } = terminal;
  const seen = seenTurnOf(terminal);
  const group = inboxGroupOf(state, turn, seen);
  const request =
    state === "needs_you" && createdAt !== undefined && since !== null
      ? { reference, createdAt, turn, blockedAt: since }
      : null;
  return {
    reference,
    createdAt: createdAt ?? null,
    group,
    state,
    title: inboxEntryTitle(terminal),
    agent: status?.app?.trim() || null,
    kind: status?.kind ?? null,
    message: status?.msg ?? null,
    progress: status?.progress ?? null,
    since,
    turn,
    parent,
    ...(detached && { detached: true }),
    cwd: terminal.foreground?.cwd ?? null,
    request,
    mark: group === "idle" ? { ...NO_INBOX_MARK, read: true } : NO_INBOX_MARK,
  };
}

/**
 * Project live agents and their child terminals from core facts. Clients use pane placement to order the visible list;
 * falls back to live terminal list when no entries exist. `resolve` checks against the same facts whether a request is still current;
 * kept terminals waiting for a replacement shell still count as present (so marks are not lost), while resolving as unavailable for requests.
 */
export function projectInbox(
  environmentId: string,
  cores: Iterable<CoreTerminals>,
  origin?: InboxProjectionOrigin,
): ProjectedInbox {
  const entries: InboxEntry[] = [];
  const live: InboxTerminal[] = [];
  const answerable = new Map<string, Map<string, Answerable>>();
  const targets = [...cores];
  for (const { coreId, terminals, placed, machine } of targets) {
    if (answerable.has(coreId)) continue;
    const byAddress = new Map<string, Answerable>();
    answerable.set(coreId, byAddress);
    for (const terminal of terminals) {
      if (terminal.state !== "live") continue;
      // Kept terminal lost its foreground process and is waiting for core to spawn a replacement shell: excluded from Inbox, yet still live.
      if (!terminal.foreground) {
        byAddress.set(terminal.address, {
          blocked: false,
          createdAt: terminal.created_ms,
          current: null,
          waiting: true,
        });
        continue;
      }
      const reference = { environmentId, coreId, terminalId: terminal.address };
      // Bot-managed coding Runs (Decision 0049) and Scratch terminals (Decision 0113) never appear as Inbox rows or live fallback entries.
      if (
        terminal.labels?.[BOT_OWNED_TERMINAL_LABEL] ||
        terminal.labels?.[SCRATCH_TERMINAL_LABEL]
      ) {
        byAddress.set(terminal.address, {
          blocked: terminal.status
            ? parseCoreAgentState(terminal.status.state) === "needs_you"
            : false,
          createdAt: terminal.created_ms,
          current: null,
          waiting: false,
        });
        continue;
      }
      live.push({ reference, title: inboxFallbackTitle(terminal) });
      const parent = parentReference(
        reference,
        terminal.parent,
        targets,
        machine?.sourceCoreId ?? coreId,
      );
      const detached = placed !== undefined && !placed.has(terminal.address);
      const entry =
        terminal.reported || parent
          ? entryOf(reference, terminal, parent, detached || !terminal.status)
          : undefined;
      byAddress.set(terminal.address, {
        blocked: entry?.state === "needs_you",
        createdAt: terminal.created_ms,
        current: entry?.request ?? null,
        waiting: false,
      });
      if (entry) entries.push(entry);
    }
  }
  entries.sort(compareInboxEntries);
  return {
    inbox: { entries, fallback: entries.length ? null : live },
    ...(origin !== undefined && { origin }),
    resolve(target) {
      const request = "reference" in target ? target : undefined;
      const reference = "reference" in target ? target.reference : target;
      if (reference.environmentId !== environmentId) return { status: "terminal_unavailable" };
      const terminals = answerable.get(reference.coreId);
      if (!terminals) return { status: "core_unavailable" };
      const terminal = terminals.get(reference.terminalId);
      if (
        !terminal ||
        (request &&
          (terminal.waiting ||
            (terminal.createdAt !== undefined && terminal.createdAt !== request.createdAt)))
      )
        return { status: "terminal_unavailable" };
      if (!terminal.blocked) return { status: "handled" };
      if (!request) return { status: "current", reference };
      const { current } = terminal;
      if (!current) return { status: "unverifiable" };
      return current.turn === request.turn && current.blockedAt === request.blockedAt
        ? { status: "current", reference }
        : { status: "superseded" };
    },
  };
}

function parentReference(
  reference: TerminalReference,
  parent: string | null,
  targets: readonly CoreTerminals[],
  sourceCoreId: string,
): TerminalReference | null {
  if (!parent) return null;
  const slash = parent.indexOf("/");
  if (slash < 0) return { ...reference, terminalId: parent };
  const prefix = parent.slice(0, slash);
  const local = targets.find(({ coreId }) => coreId === sourceCoreId);
  const direct =
    prefix === local?.coreName
      ? local
      : targets.find(
          (target) =>
            target.coreId === prefix ||
            (target.machine?.sourceCoreId === sourceCoreId && target.machine.name === prefix),
        );
  const byHost = direct
    ? []
    : targets.filter(
        (target) => target.machine?.sourceCoreId === sourceCoreId && target.machine.host === prefix,
      );
  const coreId = direct?.coreId ?? (byHost.length === 1 ? byHost[0]?.coreId : undefined);
  return coreId ? { ...reference, coreId, terminalId: parent.slice(slash + 1) } : null;
}

const coreListSchema = z.object({ terminals: z.array(coreTerminalSchema) });

/** Read the core directory once and project directly; used for authoritative verification when opening a request, independent of subscription lag. */
export async function readInbox(
  coreSessions: CoreSessions,
  environmentId: string,
  signal?: AbortSignal,
): Promise<ProjectedInbox> {
  const sessions = await coreSessions.list(signal, { refresh: true });
  return projectInbox(
    environmentId,
    sessions.map(({ coreId, directory }) => ({
      coreId,
      terminals: coreListSchema.parse(directory).terminals,
    })),
  );
}
