import { SCRATCH_TERMINAL_LABEL } from "@sigo/environment/contract";
import { topicCursorSchema, type TopicCursor } from "@sigo/relay/contract";
import { z } from "zod";

import { handoffSchema, type Handoff } from "./handoff.ts";
import { operationApprovalSchema, type OperationApproval } from "./operation-approval.ts";
import { terminalReferenceSchema, type TerminalReference } from "./reference.ts";

/** Five values of core `status.state` (OSC 7501). */
export const AGENT_STATES = ["idle", "working", "done", "blocked", "error"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const HERDR_PINNED_LABEL = "herdr.pinned";
export const HERDR_SEEN_LABEL = "herdr.seen";

/** Core terminal label attached to Bot-owned Run terminals so they stay out of raw terminal Inbox rows (Decision 0049). */
export const BOT_OWNED_TERMINAL_LABEL = "sigo.bot";

export { SCRATCH_TERMINAL_LABEL };

/** Inbox groups: Needs you, Done, In progress, Idle, displayed in this order. */
export const INBOX_GROUPS = ["attention", "done", "active", "idle"] as const;
export type InboxGroup = (typeof INBOX_GROUPS)[number];

/**
 * Canonical mapping from state to group (domain model section 0): blocked and error map to Needs you, working maps to In progress,
 * and idle/done agents are split between Done and Idle by whether the current turn has been seen. Falls back to this turn's reported state when no shared mark exists.
 */
export function inboxGroupOf(
  state: AgentState | null,
  turn = 0,
  seen: number | null = null,
): InboxGroup {
  switch (state) {
    case "blocked":
    case "error":
      return "attention";
    case "working":
      return "active";
    case null:
      return "idle";
    default:
      return (seen === null ? state === "done" : turn > seen) ? "done" : "idle";
  }
}

export function isAgentState(value: string): value is AgentState {
  return (AGENT_STATES as readonly string[]).includes(value);
}

export const inboxRequestSchema: z.ZodObject<{
  reference: z.ZodObject<{
    environmentId: z.ZodString;
    coreId: z.ZodString;
    address: z.ZodString;
  }>;
  createdAt: z.ZodNumber;
  turn: z.ZodNumber;
  blockedAt: z.ZodNumber;
}> = z.object({
  reference: terminalReferenceSchema,
  createdAt: z.number().int().nonnegative(),
  turn: z.number().int().nonnegative(),
  blockedAt: z.number().int().nonnegative(),
});
/** Identity of a blocked request: `(coreId, address, created_ms, turn, status_ms)`. */
export type InboxRequest = z.infer<typeof inboxRequestSchema>;

/**
 * Inbox marks (owned by the Environment, consistent across all Trusted devices). Read and snooze are keyed by entry identity:
 * entering a new turn or changing state invalidates old marks; mute is keyed by terminal (address + creation time) and expires when the terminal ends.
 */
export interface InboxMark {
  read: boolean;
  /** Snooze expiration timestamp; moves entry into the collapsed row until expired, then resets to null. */
  snoozedUntil: number | null;
  /** When the request is still active at snooze expiry: holds that expiry timestamp so push notifications can fire once more. */
  remindedAt: number | null;
  muted: boolean;
  /** Shared `herdr.pinned` core label on live terminals; omitted when unpinned (ADR-0072). */
  pinned?: true | undefined;
}

/** Unmarked baseline: projected entries start here before Environment-side marks are applied. */
export const NO_INBOX_MARK: InboxMark = Object.freeze({
  read: false,
  snoozedUntil: null,
  remindedAt: null,
  muted: false,
});

/** Single numbered choice on a screen-parsed Inbox permission prompt (ADR-0086, SIGO-1036). */
export interface InboxPermissionOption {
  key: string;
  text: string;
}

/** Screen-parsed permission prompt attached to a blocked Inbox entry (ADR-0086, SIGO-1036). */
export interface InboxPermissionPrompt {
  question: string;
  command?: string | undefined;
  options: InboxPermissionOption[];
  escape?: string | undefined;
}

/** Inbox entry for a reporting terminal; fields come directly from core `terminal.get`. */
export interface InboxEntry {
  reference: TerminalReference;
  /** `created_ms`: terminal creation timestamp, distinguishing sequential terminals at the same address; null if omitted by core. */
  createdAt: number | null;
  group: InboxGroup;
  /** `status.state`; null when reported but cleared. */
  state: AgentState | null;
  /** `status.title`, falling back in order to terminal name, terminal title, and address. */
  title: string;
  /** `status.app`: agent type reporting status (claude / codex / opencode); null if unreported. */
  agent: string | null;
  /** `status.kind` (permission / question / auth, blocked only). */
  kind: string | null;
  /** `status.msg`: question text of the request. */
  message: string | null;
  /** `status.progress`: 0..100. */
  progress: number | null;
  /** `status_ms`: timestamp when the current state began. */
  since: number | null;
  turn: number;
  /** Parent terminal that spawned it (helpers nest under the parent entry). */
  parent: TerminalReference | null;
  /** Occupies no pane in the shared layout; only shown as a child entry of another agent. */
  detached?: true | undefined;
  /** Current working directory of the foreground process. */
  cwd: string | null;
  /** Verifiable request identity, populated only on blocked entries with complete identity fields; null otherwise. */
  request: InboxRequest | null;
  mark: InboxMark;
  /** Structured permission command and numbered options parsed from the terminal screen (ADR-0086, SIGO-1036). */
  permission?: InboxPermissionPrompt | undefined;
}

/** Live terminal that can be opened directly during fallback mode. */
export interface InboxTerminal {
  reference: TerminalReference;
  title: string;
}

export interface TerminalInbox {
  approvals?: OperationApproval[] | undefined;
  entries: InboxEntry[];
  /** Fallback when no terminals in the Environment have reported: lists live terminals; null when entries are present. */
  fallback: InboxTerminal[] | null;
  /** Handoff entry: attached only by desktop-hosted Host daemon after the user leaves the computer; not produced by the agent projection itself. */
  handoff?: Handoff | undefined;
}

const text = z.string().max(64 * 1024);

const timestamp = z.number().int().nonnegative();

export const inboxMarkSchema: z.ZodType<InboxMark> = z.object({
  read: z.boolean(),
  snoozedUntil: timestamp.nullable(),
  remindedAt: timestamp.nullable(),
  muted: z.boolean(),
  pinned: z.literal(true).optional(),
});

export const inboxPermissionOptionSchema: z.ZodType<InboxPermissionOption> = z.object({
  key: z.string().min(1).max(16),
  text: text,
});

export const inboxPermissionPromptSchema: z.ZodType<InboxPermissionPrompt> = z.object({
  question: text,
  command: text.optional(),
  options: z.array(inboxPermissionOptionSchema).max(16),
  escape: text.optional(),
});

export const inboxEntrySchema: z.ZodType<InboxEntry> = z.object({
  reference: terminalReferenceSchema,
  createdAt: timestamp.nullable(),
  group: z.enum(INBOX_GROUPS),
  state: z.enum(AGENT_STATES).nullable(),
  title: text,
  // Older Environments omit this field: treat as unreported.
  agent: text.nullable().default(null),
  kind: text.nullable(),
  message: text.nullable(),
  progress: z.number().int().min(0).max(255).nullable(),
  since: z.number().int().nonnegative().nullable(),
  turn: z.number().int().nonnegative(),
  parent: terminalReferenceSchema.nullable(),
  detached: z.literal(true).optional(),
  cwd: text.nullable(),
  request: inboxRequestSchema.nullable(),
  mark: inboxMarkSchema,
  permission: inboxPermissionPromptSchema.optional(),
});

/**
 * Entry identity: terminal (address + creation time) x turn x state x state-entry timestamp. When blocked, this equals the request identity
 * `(coreId, address, created_ms, turn, status_ms)`; read and snooze marks are keyed by this.
 */
export interface InboxEntryIdentity {
  reference: TerminalReference;
  createdAt: number | null;
  turn: number;
  state: AgentState | null;
  since: number | null;
}

export const inboxEntryIdentitySchema: z.ZodType<InboxEntryIdentity> = z.object({
  reference: terminalReferenceSchema,
  createdAt: timestamp.nullable(),
  turn: timestamp,
  state: z.enum(AGENT_STATES).nullable(),
  since: timestamp.nullable(),
});

export function inboxEntryIdentity({
  reference,
  createdAt,
  turn,
  state,
  since,
}: InboxEntryIdentity): InboxEntryIdentity {
  return { reference, createdAt, turn, state, since };
}

/** While a terminal remains in the foreground, mark the same turn as seen only once. */
export function viewedTurnKey({ reference, createdAt, turn }: InboxEntryIdentity): string {
  return JSON.stringify([referenceKey(reference), createdAt, turn]);
}

/** Entry identity corresponding to a request (used to mark read when opening a notification that verifies as current). */
export function requestIdentity(request: InboxRequest): InboxEntryIdentity {
  return {
    reference: request.reference,
    createdAt: request.createdAt,
    turn: request.turn,
    state: "blocked",
    since: request.blockedAt,
  };
}

/** Whether two request identities refer to the same request (same terminal, creation time, turn, and blocked entry). */
export function sameInboxRequest(a: InboxRequest, b: InboxRequest): boolean {
  return (
    a.reference.environmentId === b.reference.environmentId &&
    a.reference.coreId === b.reference.coreId &&
    a.reference.address === b.reference.address &&
    a.createdAt === b.createdAt &&
    a.turn === b.turn &&
    a.blockedAt === b.blockedAt
  );
}

/** Mark actions a user can perform on an entry: mark read, snooze for 1 hour, mute this terminal, or unmute. */
export const INBOX_MARK_ACTIONS = ["read", "snooze", "mute", "unmute"] as const;
export type InboxMarkAction = (typeof INBOX_MARK_ACTIONS)[number];

/** Extended mark actions including `herdr.pinned` and `herdr.seen` label operations on the Protobuf daemon path (ADR-0072). */
export const EXTENDED_INBOX_MARK_ACTIONS = [
  "read",
  "snooze",
  "mute",
  "unmute",
  "unread",
  "pin",
  "unpin",
] as const;
export type ExtendedInboxMarkAction = (typeof EXTENDED_INBOX_MARK_ACTIONS)[number];

export const inboxMarkRequestSchema: z.ZodType<{
  action: InboxMarkAction;
  entry: InboxEntryIdentity;
}> = z.object({
  action: z.enum(INBOX_MARK_ACTIONS),
  entry: inboxEntryIdentitySchema,
});
export type InboxMarkRequest = z.infer<typeof inboxMarkRequestSchema>;

export const extendedInboxMarkRequestSchema: z.ZodType<{
  action: ExtendedInboxMarkAction;
  entry: InboxEntryIdentity;
}> = z.object({
  action: z.enum(EXTENDED_INBOX_MARK_ACTIONS),
  entry: inboxEntryIdentitySchema,
});
export type ExtendedInboxMarkRequest = z.infer<typeof extendedInboxMarkRequestSchema>;

/** Extract snoozed entries into a collapsed row; keep remaining entries in their groups. */
export function partitionSnoozed(entries: readonly InboxEntry[]): {
  entries: InboxEntry[];
  snoozed: InboxEntry[];
} {
  return {
    entries: entries.filter(({ mark }) => mark.snoozedUntil === null),
    snoozed: entries.filter(({ mark }) => mark.snoozedUntil !== null).sort(compareInboxEntries),
  };
}

export const terminalInboxSchema: z.ZodType<TerminalInbox> = z.object({
  approvals: z.array(operationApprovalSchema).max(64).optional(),
  entries: z.array(inboxEntrySchema),
  fallback: z.array(z.object({ reference: terminalReferenceSchema, title: text })).nullable(),
  handoff: handoffSchema.optional(),
});

/**
 * Inbox stream (NDJSON): initial `snapshot` frame followed by per-entry deltas; replaces with a full `snapshot` on fallback changes or core reconnects.
 */
export const inboxCursorSchema: z.ZodObject<{ id: z.ZodString; seq: z.ZodNumber }> = z.object({
  id: z.string().min(1).max(64),
  seq: z.number().int().positive(),
});
export type InboxCursor = z.infer<typeof inboxCursorSchema>;

export const inboxResumeRequestSchema: z.ZodObject<{
  resume: z.ZodOptional<z.ZodObject<{ cursor: z.ZodOptional<typeof inboxCursorSchema> }>>;
}> = z.object({ resume: z.object({ cursor: inboxCursorSchema.optional() }).optional() });

type InboxChange =
  | { kind: "snapshot"; inbox: TerminalInbox }
  | { kind: "entry"; entry: InboxEntry }
  | { kind: "removed"; reference: TerminalReference };

export type InboxEvent =
  | (InboxChange & { cursor?: InboxCursor | undefined })
  | { kind: "resumed"; cursor: InboxCursor };

export const inboxEventSchema: z.ZodType<InboxEvent> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    inbox: terminalInboxSchema,
    cursor: inboxCursorSchema.optional(),
  }),
  z.object({
    kind: z.literal("entry"),
    entry: inboxEntrySchema,
    cursor: inboxCursorSchema.optional(),
  }),
  z.object({
    kind: z.literal("removed"),
    reference: terminalReferenceSchema,
    cursor: inboxCursorSchema.optional(),
  }),
  z.object({ kind: z.literal("resumed"), cursor: inboxCursorSchema }),
]);

export const INBOX_SUBSCRIPTION_PATH = "/api/channel/topics/inbox";

export const inboxSubscriptionRequestSchema: z.ZodObject<{
  cursor: z.ZodOptional<typeof topicCursorSchema>;
}> = z.object({ cursor: topicCursorSchema.optional() });

type InboxPatch = Exclude<InboxChange, { kind: "snapshot" }>;

export type InboxSubscriptionFrame =
  | { kind: "snapshot"; cursor: TopicCursor; inbox: TerminalInbox }
  | { kind: "changes"; from: TopicCursor; cursor: TopicCursor; changes: InboxPatch[] }
  | { kind: "caught-up"; cursor: TopicCursor };

/** Changes atomically advance from one cursor through a possibly coalesced publication. */
export const inboxSubscriptionFrameSchema: z.ZodType<InboxSubscriptionFrame> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("snapshot"),
      cursor: topicCursorSchema,
      inbox: terminalInboxSchema,
    }),
    z.object({
      kind: z.literal("changes"),
      from: topicCursorSchema,
      cursor: topicCursorSchema,
      changes: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("entry"), entry: inboxEntrySchema }),
            z.object({ kind: z.literal("removed"), reference: terminalReferenceSchema }),
          ]),
        )
        .min(1),
    }),
    z.object({ kind: z.literal("caught-up"), cursor: topicCursorSchema }),
  ],
);

function referenceKey({ environmentId, coreId, address }: TerminalReference): string {
  return JSON.stringify([environmentId, coreId, address]);
}

/** Sort by group order first, then newest state-entry timestamp within a group, then address. */
export function compareInboxEntries(a: InboxEntry, b: InboxEntry): number {
  return (
    INBOX_GROUPS.indexOf(a.group) - INBOX_GROUPS.indexOf(b.group) ||
    (b.since ?? 0) - (a.since ?? 0) ||
    (b.createdAt ?? 0) - (a.createdAt ?? 0) ||
    referenceKey(a.reference).localeCompare(referenceKey(b.reference))
  );
}

/**
 * Compute deltas between two Inbox snapshots; emit a full snapshot whenever either side is in fallback or handoff changed
 * (handoff travels only with snapshots so older clients that do not recognize it still parse cleanly).
 */
export function diffInbox(previous: TerminalInbox, next: TerminalInbox): InboxChange[] {
  if (
    JSON.stringify(previous.approvals) !== JSON.stringify(next.approvals) ||
    JSON.stringify(previous.handoff) !== JSON.stringify(next.handoff)
  )
    return [{ kind: "snapshot", inbox: next }];
  if (previous.fallback || next.fallback) {
    return JSON.stringify(previous) === JSON.stringify(next)
      ? []
      : [{ kind: "snapshot", inbox: next }];
  }
  const before = new Map(previous.entries.map((entry) => [referenceKey(entry.reference), entry]));
  const events: InboxChange[] = [];
  for (const entry of next.entries) {
    const key = referenceKey(entry.reference);
    const old = before.get(key);
    before.delete(key);
    if (!old || JSON.stringify(old) !== JSON.stringify(entry))
      events.push({ kind: "entry", entry });
  }
  for (const { reference } of before.values()) events.push({ kind: "removed", reference });
  return events;
}

/** Apply a stream event to the local Inbox; receiving a delta before the initial snapshot is a protocol error. */
export function applyInboxEvent(
  inbox: TerminalInbox | undefined,
  event: InboxEvent,
): TerminalInbox {
  if (event.kind === "snapshot") return event.inbox;
  if (!inbox) throw new Error("Inbox event before snapshot.");
  if (event.kind === "resumed") return inbox;
  const key = referenceKey(event.kind === "entry" ? event.entry.reference : event.reference);
  const entries = inbox.entries.filter((entry) => referenceKey(entry.reference) !== key);
  if (event.kind === "entry") entries.push(event.entry);
  entries.sort(compareInboxEntries);
  return {
    entries,
    fallback: entries.length ? null : inbox.fallback,
    ...(inbox.handoff && { handoff: inbox.handoff }),
  };
}

const MAX_INBOX_EVENT_LENGTH = 4 * 1024 * 1024;

/** Parse the Inbox stream line-by-line; fails without skipping on oversized lines or trailing incomplete lines. */
export async function* readInboxEvents(
  chunks: AsyncIterable<string>,
): AsyncGenerator<InboxEvent, void, unknown> {
  let pending = "";
  for await (const chunk of chunks) {
    pending += chunk;
    let start = 0;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n", start)) {
      if (end - start > MAX_INBOX_EVENT_LENGTH) throw new Error("Inbox event exceeds limit.");
      yield inboxEventSchema.parse(JSON.parse(pending.slice(start, end)));
      start = end + 1;
    }
    pending = pending.slice(start);
    if (pending.length > MAX_INBOX_EVENT_LENGTH) throw new Error("Inbox event exceeds limit.");
  }
  if (pending) throw new Error("Incomplete inbox event.");
}

export const inboxResolutionSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      status: z.ZodLiteral<"current">;
      reference: z.ZodObject<{
        environmentId: z.ZodString;
        coreId: z.ZodString;
        address: z.ZodString;
      }>;
    }>,
    z.ZodObject<{
      status: z.ZodEnum<{
        handled: "handled";
        superseded: "superseded";
        unverifiable: "unverifiable";
        terminal_unavailable: "terminal_unavailable";
        core_unavailable: "core_unavailable";
      }>;
    }>,
  ],
  "status"
> = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("current"),
    reference: terminalReferenceSchema,
  }),
  z.object({
    status: z.enum([
      "handled",
      "superseded",
      "unverifiable",
      "terminal_unavailable",
      "core_unavailable",
    ]),
  }),
]);
export type InboxResolution = z.infer<typeof inboxResolutionSchema>;
