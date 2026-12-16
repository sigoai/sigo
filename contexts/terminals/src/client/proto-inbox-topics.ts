import {
  createDaemonRpcClient,
  DaemonRpcError,
  decodeOpenHeader,
  decodeResponseFrame,
  InboxService,
  StatusCode,
  type ProtoInboxDisplayEntry,
  type ProtoInboxDisplaySnapshot,
} from "@sigo/daemon-protocol";
import {
  TopicUnavailable,
  type ChannelRead,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import type { Session, Stream } from "@sigo/secure-channel";

import {
  applyInboxEvent,
  inboxSubscriptionRequestSchema,
  type InboxEvent,
  type TerminalInbox,
} from "../inbox.ts";
import { cachedInboxSnapshotSchema, type OfflineInboxSnapshot } from "../offline-inbox.ts";
import {
  decodeProtoInboxEvent,
  mapAgentStateFromProto,
  mapInboxGroupFromProto,
  mapInboxRpcError,
  mapRefFromProto,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxUnauthorizedError,
} from "./proto-inbox-codec.ts";

const encoder = new TextEncoder();

function decodeProtoDisplayEntry(entry: ProtoInboxDisplayEntry) {
  const mark = entry.mark;
  return {
    reference: mapRefFromProto(entry.reference),
    createdAt: entry.hasCreatedAt ? entry.createdAt : null,
    group: mapInboxGroupFromProto(entry.group),
    state: mapAgentStateFromProto(entry.state),
    title: entry.title,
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

export function decodeProtoDisplaySnapshot(
  snapshot: ProtoInboxDisplaySnapshot,
): OfflineInboxSnapshot {
  return cachedInboxSnapshotSchema.parse({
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

/** Subscribe to `InboxService/StreamInboxDisplay` events over an established mux `Session`. */
export async function* streamProtoInboxDisplayEvents(
  session: Session,
  signal: AbortSignal,
  resumeCursor?: TopicCursor,
): AsyncGenerator<ProtoInboxDisplayEvent, void, undefined> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    const request = resumeCursor
      ? { resumeCursor: { id: resumeCursor.generation, seq: resumeCursor.seq } }
      : {};
    for await (const raw of client.serverStream(InboxService.method.streamInboxDisplay, request, {
      signal,
      priority: "metadata",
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
  } finally {
    client.dispose();
  }
}

function jsonErrorRead(status: number, error: string): ChannelRead {
  const bytes = encoder.encode(JSON.stringify({ error }));
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

/**
 * Open a `ChannelRead` streaming NDJSON topic frames (`snapshot` / `caught-up`) for
 * `/api/channel/topics/inbox-display` backed by `InboxService/StreamInboxDisplay`.
 */
export async function openProtoInboxDisplayChannelRead(
  session: Session,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> {
  const parsed = inboxSubscriptionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonErrorRead(400, "invalid_request");
  }
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const iterator = streamProtoInboxDisplayEvents(session, active, parsed.data.cursor)[
    Symbol.asyncIterator
  ]();

  let firstEvent: ProtoInboxDisplayEvent;
  try {
    const first = await iterator.next();
    if (first.done) return jsonErrorRead(503, "core_unavailable");
    firstEvent = first.value;
  } catch (error) {
    if (error instanceof ProtoInboxCoreUnavailableError) {
      return jsonErrorRead(503, "core_unavailable");
    }
    if (error instanceof ProtoInboxUnauthorizedError) {
      return jsonErrorRead(401, "session_required");
    }
    if (error instanceof ProtoInboxInvalidRequestError) {
      return jsonErrorRead(400, "invalid_request");
    }
    throw error;
  }

  return {
    head: { status: 200, headers: { "content-type": "application/x-ndjson" } },
    body: {
      async *[Symbol.asyncIterator]() {
        try {
          if (firstEvent.kind === "snapshot") {
            yield encoder.encode(
              JSON.stringify({
                kind: "snapshot",
                cursor: firstEvent.cursor,
                value: firstEvent.value,
              }) + "\n",
            );
          }
          yield encoder.encode(
            JSON.stringify({ kind: "caught-up", cursor: firstEvent.cursor }) + "\n",
          );
          while (!active.aborted) {
            const next = await iterator.next();
            if (next.done) break;
            if (next.value.kind === "snapshot") {
              yield encoder.encode(
                JSON.stringify({
                  kind: "snapshot",
                  cursor: next.value.cursor,
                  value: next.value.value,
                }) + "\n",
              );
            }
          }
        } finally {
          controller.abort();
          await iterator.return?.().catch(() => undefined);
        }
      },
    },
  };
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

/**
 * Subscribe to `InboxService/StreamInbox` as a `ChannelManager` `TopicPublication<TerminalInbox>`
 * stream (client-initiated fallback and reconnect path).
 */
export async function* streamProtoInboxTopic(
  session: Session,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncGenerator<TopicPublication<TerminalInbox>, void, undefined> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  async function* decodedEvents(): AsyncGenerator<InboxEvent, void, undefined> {
    try {
      const request = {
        enableResume: true,
        ...(resumeCursor && {
          resumeCursor: { id: resumeCursor.generation, seq: resumeCursor.seq },
        }),
      };
      for await (const raw of client.serverStream(InboxService.method.streamInbox, request, {
        signal,
        priority: "metadata",
        compressible: true,
      })) {
        const decoded = decodeProtoInboxEvent(raw);
        if (decoded) yield decoded;
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      mapInboxRpcError(error);
    } finally {
      client.dispose();
    }
  }

  try {
    yield* adaptInboxEventsToTopic(decodedEvents(), resumeCursor);
  } catch (error) {
    if (error instanceof ProtoInboxCoreUnavailableError) {
      throw new TopicUnavailable();
    }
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
 * `OpenHeader.method` is `/sigo.terminals.v1.InboxService/StreamInbox`, returning an
 * `AsyncIterable<TopicPublication<TerminalInbox>>` for `ChannelManager`.
 */
export function acceptProtoEarlyInboxTopic(
  stream: Stream,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncIterable<TopicPublication<TerminalInbox>> | undefined {
  if (stream.id % 2 !== 0) return undefined;
  let method = "";
  try {
    method = decodeOpenHeader(stream.options.metadata).method;
  } catch {
    return undefined;
  }
  if (method !== InboxService.method.streamInbox.path) return undefined;

  return {
    async *[Symbol.asyncIterator]() {
      try {
        yield* adaptInboxEventsToTopic(readEarlyInboxEvents(stream, signal), resumeCursor);
      } catch (error) {
        if (error instanceof ProtoInboxCoreUnavailableError) {
          throw new TopicUnavailable();
        }
        throw error;
      }
    },
  };
}
