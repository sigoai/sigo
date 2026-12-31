import {
  createDaemonRpcClient,
  DaemonRpcError,
  decodeOpenHeader,
  decodeResponseFrame,
  encodeProto,
  InboxService,
  StatusCode,
  type DaemonRpcClient,
  type InboxDisplayEntry,
  type InboxDisplaySnapshot,
} from "@sigo/daemon-protocol";
import {
  topicKey,
  TopicUnavailable,
  type ChannelTopic,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import type { Session, Stream } from "@sigo/secure-channel";

import {
  applyInboxEvent,
  type InboxCursor,
  type InboxEvent,
  type TerminalInbox,
} from "../inbox.ts";
import {
  cachedInboxSnapshotSchema,
  OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION,
  type OfflineInboxSnapshot,
} from "../offline-inbox.ts";
import { shownTitle } from "../tab-label.ts";
import {
  decodeProtoInboxEvent,
  mapAgentStateFromProto,
  mapInboxGroupFromProto,
  mapInboxRpcError,
  mapRefFromProto,
  ProtoInboxCoreUnavailableError,
} from "./proto-inbox-codec.ts";

function decodeProtoDisplayEntry(entry: InboxDisplayEntry) {
  const mark = entry.mark;
  return {
    reference: mapRefFromProto(entry.reference),
    createdAt: entry.hasCreatedAt ? entry.createdAt : null,
    group: mapInboxGroupFromProto(entry.group),
    state: mapAgentStateFromProto(entry.state),
    title: shownTitle(entry.title),
    agent: entry.agent.length > 0 ? entry.agent : null,
    kind: entry.kind.length > 0 ? entry.kind : null,
    cwd: entry.cwd.length > 0 ? entry.cwd : null,
    progress: entry.hasProgress ? entry.progress : null,
    since: entry.hasSince ? entry.since : null,
    turn: entry.turn,
    parent: entry.parent ? mapRefFromProto(entry.parent) : null,
    ...(entry.detached ? { detached: true as const } : {}),
    mark: {
      read: mark?.read ?? false,
      snoozedUntil: mark?.hasSnoozedUntil ? mark.snoozedUntil : null,
      remindedAt: mark?.hasRemindedAt ? mark.remindedAt : null,
      muted: mark?.muted ?? false,
    },
  };
}

export function decodeProtoDisplaySnapshot(snapshot: InboxDisplaySnapshot): OfflineInboxSnapshot {
  return cachedInboxSnapshotSchema.parse({
    schemaVersion: OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION,
    savedAt: snapshot.savedAt,
    entries: snapshot.entries.map(decodeProtoDisplayEntry),
  });
}

export type ProtoInboxDisplayEvent =
  | {
      readonly kind: "snapshot";
      readonly cursor: TopicCursor;
      readonly value: OfflineInboxSnapshot;
    }
  | { readonly kind: "resumed"; readonly cursor: TopicCursor };

/** Subscribe to `InboxService/StreamInboxDisplay`, the bounded Inbox kept for offline display. */
export async function* streamProtoInboxDisplay(
  rpc: DaemonRpcClient,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncGenerator<ProtoInboxDisplayEvent, void, undefined> {
  try {
    const request = resumeCursor
      ? { resumeCursor: { id: resumeCursor.generation, seq: resumeCursor.seq } }
      : {};
    for await (const raw of rpc.serverStream(InboxService.method.streamInboxDisplay, request, {
      signal,
      priority: "metadata",
      compressible: true,
    })) {
      const cursor =
        raw.cursor && raw.cursor.id && raw.cursor.seq > 0
          ? { generation: raw.cursor.id, seq: raw.cursor.seq }
          : undefined;
      if (!cursor) continue;
      if (raw.event.case === "snapshot") {
        yield {
          kind: "snapshot",
          cursor,
          value: decodeProtoDisplaySnapshot(raw.event.value),
        };
      } else if (raw.event.case === "resumed") {
        yield { kind: "resumed", cursor };
      }
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    mapInboxRpcError(error);
  }
}

export interface StreamProtoInboxOptions {
  readonly enableResume?: boolean;
  readonly resumeCursor?: InboxCursor;
}

/** Subscribe to `InboxService/StreamInbox` events. */
export async function* streamProtoInboxEvents(
  rpc: DaemonRpcClient,
  signal: AbortSignal,
  options: StreamProtoInboxOptions = {},
): AsyncGenerator<InboxEvent, void, undefined> {
  const { resumeCursor, enableResume = resumeCursor !== undefined } = options;
  try {
    for await (const raw of rpc.serverStream(
      InboxService.method.streamInbox,
      { enableResume, ...(resumeCursor && { resumeCursor }) },
      { signal, priority: "metadata", compressible: true },
    )) {
      const decoded = decodeProtoInboxEvent(raw);
      if (decoded) yield decoded;
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    mapInboxRpcError(error);
  }
}

async function* openInboxEvents(
  session: Session,
  cursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncGenerator<InboxEvent, void, undefined> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    yield* streamProtoInboxEvents(rpc, signal, {
      enableResume: true,
      ...(cursor && { resumeCursor: { id: cursor.generation, seq: cursor.seq } }),
    });
  } finally {
    rpc.dispose();
  }
}

async function* adaptInboxEventsToTopic(
  events: AsyncIterable<InboxEvent>,
  resumeCursor: TopicCursor | undefined,
): AsyncGenerator<TopicPublication<TerminalInbox>, void, undefined> {
  let lastCursor: TopicCursor | undefined = resumeCursor;
  let syntheticSeq = 0;
  let caughtUp = false;
  let pendingChanges: InboxEvent[] = [];

  for await (const event of events) {
    const frameCursor: TopicCursor | undefined = event.cursor
      ? { generation: event.cursor.id, seq: event.cursor.seq }
      : undefined;
    if (event.kind === "snapshot") {
      pendingChanges = [];
      const cursor = frameCursor ?? { generation: "proto", seq: ++syntheticSeq };
      lastCursor = cursor;
      const snapshot = event.inbox;
      yield { kind: "snapshot", cursor, apply: () => snapshot };
      if (!caughtUp) {
        caughtUp = true;
        yield { kind: "caught-up", cursor };
      }
      continue;
    }
    if (event.kind === "resumed") {
      const cursor = frameCursor ?? lastCursor;
      if (!caughtUp && cursor) {
        caughtUp = true;
        yield { kind: "caught-up", cursor };
      }
      continue;
    }
    pendingChanges.push(event);
    if (!frameCursor) continue;
    const from = lastCursor;
    const batch = pendingChanges;
    pendingChanges = [];
    lastCursor = frameCursor;
    if (from && from.generation === frameCursor.generation) {
      yield {
        kind: "changes",
        from,
        cursor: frameCursor,
        apply(inbox) {
          const updated = batch.reduce(applyInboxEvent, inbox);
          return { ...updated, ...(inbox.approvals && { approvals: inbox.approvals }) };
        },
      };
      if (!caughtUp) {
        caughtUp = true;
        yield { kind: "caught-up", cursor: frameCursor };
      }
    }
  }
}

async function* publishInboxEvents(
  events: AsyncIterable<InboxEvent>,
  resumeCursor: TopicCursor | undefined,
): AsyncGenerator<TopicPublication<TerminalInbox>, void, undefined> {
  try {
    yield* adaptInboxEventsToTopic(events, resumeCursor);
  } catch (error) {
    if (error instanceof ProtoInboxCoreUnavailableError) throw new TopicUnavailable();
    throw error;
  }
}

async function* readEarlyInboxEvents(
  stream: Stream,
  signal: AbortSignal,
): AsyncGenerator<InboxEvent, void, undefined> {
  const onAbort = () => stream.reset();
  if (signal.aborted) {
    stream.reset();
    throw signal.reason;
  }
  signal.addEventListener("abort", onAbort, { once: true });
  let sawTrailer = false;
  try {
    for await (const raw of stream.messages) {
      const frame = decodeResponseFrame(InboxService.method.streamInbox.output, raw);
      if (frame.kind === "message") {
        if (sawTrailer) {
          throw new DaemonRpcError(
            StatusCode.INTERNAL,
            "",
            "Received message frame after RPC trailer.",
          );
        }
        const decoded = decodeProtoInboxEvent(frame.value);
        if (decoded) yield decoded;
      } else {
        sawTrailer = true;
        if (frame.trailer.status !== StatusCode.OK) {
          throw DaemonRpcError.fromTrailer(frame.trailer);
        }
      }
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    mapInboxRpcError(error);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Accept a server-initiated early-subscribe Protobuf stream (even stream ID, ADR-0066) whose
 * `OpenHeader.method` is `/sigo.terminals.v1.InboxService/StreamInbox`.
 */
function acceptEarlyInbox(
  stream: Stream,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncIterable<TopicPublication<TerminalInbox>> | undefined {
  if (stream.id % 2 !== 0) return undefined;
  let method = "";
  try {
    method = decodeOpenHeader(stream.options.metadata).method;
  } catch {
    // Not a Protobuf stream, so it cannot be the early Inbox.
    return undefined;
  }
  if (method !== InboxService.method.streamInbox.path) return undefined;
  return publishInboxEvents(readEarlyInboxEvents(stream, signal), resumeCursor);
}

/** The interactive Inbox, requested in the handshake so it arrives with the first server frames. */
export const inboxChannelTopic: ChannelTopic<TerminalInbox> = {
  key: topicKey(InboxService.method.streamInbox),
  name: "inbox",
  early: {
    intent: (cursor) => ({
      operation: InboxService.method.streamInbox.path,
      payload: encodeProto(InboxService.method.streamInbox.input, {
        enableResume: true,
        ...(cursor && { resumeCursor: { id: cursor.generation, seq: cursor.seq } }),
      }),
    }),
    accept: acceptEarlyInbox,
  },
  open: (session, cursor, signal) =>
    publishInboxEvents(openInboxEvents(session, cursor, signal), cursor),
};
